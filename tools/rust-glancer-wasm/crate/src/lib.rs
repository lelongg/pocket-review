use std::{
    cell::RefCell,
    path::PathBuf,
};

use anyhow::Context as _;
use rg_analysis::{NavigationTarget, ReferenceQuery, ReferenceSearchKind};
use rg_cfg_eval::CfgOptions;
use rg_ir_model::{FileId, Span};
use rg_parse::{LineIndex, Position as ParsePosition};
use rg_project::{FileContext, Project, ProjectSnapshot};
use rg_std::CancellationToken;
use rg_workspace::{SysrootSources, WorkspaceLoweringConfig, WorkspaceMetadata};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};

thread_local! {
    static PROJECT: RefCell<Option<Project>> = const { RefCell::new(None) };
    static OUTPUT: RefCell<Vec<u8>> = const { RefCell::new(Vec::new()) };
}

#[derive(Deserialize)]
#[serde(tag = "method", rename_all = "camelCase")]
enum Request {
    #[serde(rename_all = "camelCase")]
    Load {
        metadata: cargo_metadata::Metadata,
        cfg: String,
        sysroot: Option<PathBuf>,
        #[serde(default)]
        reuse_cache: bool,
    },
    Definition(At),
    Hover(At),
    #[serde(rename_all = "camelCase")]
    References {
        #[serde(flatten)]
        at: At,
        #[serde(default)]
        include_declaration: bool,
    },
    Unload,
}

#[derive(Deserialize)]
struct At {
    path: PathBuf,
    line: u32,
    character: u32,
}

#[derive(Serialize)]
struct Pos {
    line: u32,
    character: u32,
}

#[derive(Serialize)]
struct Range {
    start: Pos,
    end: Pos,
}

#[derive(Serialize)]
struct Location {
    path: PathBuf,
    range: Range,
}

#[unsafe(no_mangle)]
pub extern "C" fn rg_alloc(len: usize) -> *mut u8 {
    let mut buffer = Vec::<u8>::with_capacity(len);
    let ptr = buffer.as_mut_ptr();
    std::mem::forget(buffer);
    ptr
}

#[unsafe(no_mangle)]
pub unsafe extern "C" fn rg_free(ptr: *mut u8, len: usize) {
    drop(unsafe { Vec::from_raw_parts(ptr, 0, len) });
}

#[unsafe(no_mangle)]
pub unsafe extern "C" fn rg_call(ptr: *mut u8, len: usize) -> u64 {
    let input = unsafe { Vec::from_raw_parts(ptr, len, len) };
    let response = match serde_json::from_slice::<Request>(&input) {
        Ok(request) => match handle(request) {
            Ok(result) => json!({ "result": result }),
            Err(error) => json!({ "error": format!("{error:#}") }),
        },
        Err(error) => json!({ "error": format!("invalid request: {error}") }),
    };
    drop(input);
    OUTPUT.with_borrow_mut(|output| {
        *output = serde_json::to_vec(&response).unwrap_or_default();
        ((output.as_ptr() as u64) << 32) | output.len() as u64
    })
}

fn handle(request: Request) -> anyhow::Result<Value> {
    match request {
        Request::Load {
            metadata,
            cfg,
            sysroot,
            reuse_cache,
        } => load(metadata, &cfg, sysroot, reuse_cache),
        Request::Unload => {
            PROJECT.with_borrow_mut(|project| *project = None);
            Ok(Value::Null)
        }
        Request::Definition(at) => with_position(&at, |snapshot, context, offset| {
            let targets = snapshot
                .analysis()
                .goto_definition(context.crate_ref, context.file, offset)?;
            let mut locations = Vec::new();
            for target in targets {
                if let Some(location) = target_location(snapshot, &target)?
                    && !locations.contains(&location)
                {
                    locations.push(location);
                }
            }
            Ok(serde_json::to_value(
                locations
                    .into_iter()
                    .map(|(path, file, span)| to_location(snapshot, path, file, span))
                    .collect::<anyhow::Result<Vec<_>>>()?,
            )?)
        }),
        Request::Hover(at) => with_position(&at, |snapshot, context, offset| {
            let Some(info) = snapshot
                .analysis()
                .hover(context.crate_ref, context.file, offset)?
            else {
                return Ok(Value::Null);
            };
            let blocks = info
                .blocks
                .into_iter()
                .map(|block| {
                    json!({
                        "kind": block.kind.to_string(),
                        "path": block.path,
                        "signature": block.signature,
                        "type": block.ty,
                        "docs": block.docs,
                    })
                })
                .collect::<Vec<_>>();
            Ok(json!({ "blocks": blocks }))
        }),
        Request::References {
            at,
            include_declaration,
        } => with_position(&at, |snapshot, context, offset| {
            references(snapshot, context, offset, include_declaration)
        }),
    }
}

fn load(
    mut metadata: cargo_metadata::Metadata,
    cfg: &str,
    sysroot: Option<PathBuf>,
    mut reuse_cache: bool,
) -> anyhow::Result<Value> {
    PROJECT.with_borrow_mut(|project| *project = None);
    let mut skipped = Vec::new();
    for package in &mut metadata.packages {
        package.targets.retain(|target| {
            let present = target.src_path.as_std_path().is_file();
            if !present {
                skipped.push(target.src_path.to_string());
            }
            present
        });
    }
    let sysroot = sysroot.and_then(SysrootSources::from_library_root);
    let has_sysroot = sysroot.is_some();
    for _ in 0..MAX_BUILD_ATTEMPTS {
        match build(metadata.clone(), cfg, sysroot.clone(), reuse_cache) {
            Ok(project) => {
                let stats = format!("{:?}", project.stats());
                PROJECT.with_borrow_mut(|slot| *slot = Some(project));
                return Ok(json!({ "sysroot": has_sysroot, "stats": stats, "skipped": skipped, "reusedCache": reuse_cache }));
            }
            Err(error) => {
                let Some(missing) = missing_source(&error) else {
                    return Err(error);
                };
                if missing.is_file() {
                    if !reuse_cache {
                        return Err(error);
                    }
                    reuse_cache = false;
                    continue;
                }
                let mut removed = false;
                for package in &mut metadata.packages {
                    package.targets.retain(|target| {
                        let keep = rg_std::path::canonicalize(target.src_path.as_std_path())
                            .map_or(true, |path| path != missing)
                            && target.src_path.as_std_path() != missing;
                        if !keep {
                            skipped.push(target.src_path.to_string());
                            removed = true;
                        }
                        keep
                    });
                }
                if !removed {
                    return Err(error);
                }
            }
        }
    }
    anyhow::bail!("too many missing sources: {}", skipped.join(", "))
}

const MAX_BUILD_ATTEMPTS: usize = 64;

fn build(
    metadata: cargo_metadata::Metadata,
    cfg: &str,
    sysroot: Option<SysrootSources>,
    reuse_cache: bool,
) -> anyhow::Result<Project> {
    let workspace = WorkspaceMetadata::lower(
        metadata,
        CfgOptions::from_rustc_cfg_output(cfg),
        WorkspaceLoweringConfig::default().cfg_test(true),
    )
    .context("normalize Cargo metadata")?;
    let workspace = workspace.with_sysroot_sources(sysroot);
    Project::builder(workspace)
        .workspace_lowering_config(WorkspaceLoweringConfig::default().cfg_test(true))
        .reuse_cache(reuse_cache)
        .build()
        .context("build project")
}

fn missing_source(error: &anyhow::Error) -> Option<PathBuf> {
    error.chain().find_map(|cause| {
        cause
            .to_string()
            .strip_prefix("failed to read source ")
            .map(PathBuf::from)
    })
}

fn with_position(
    at: &At,
    work: impl FnOnce(ProjectSnapshot<'_>, FileContext, u32) -> anyhow::Result<Value>,
) -> anyhow::Result<Value> {
    PROJECT.with_borrow(|project| {
        let project = project.as_ref().context("no project loaded")?;
        project.with_snapshot(CancellationToken::new(), |snapshot| {
            let Some(context) = snapshot.file_context_for_source_path(&at.path)? else {
                return Ok(Value::Null);
            };
            let line_index = snapshot.sources().line_index(context.file)?;
            let Some(offset) = line_index.offset_from_utf16_position(ParsePosition {
                line: at.line,
                column: at.character,
            }) else {
                return Ok(Value::Null);
            };
            work(snapshot, context, offset)
        })
    })
}

fn target_location(
    snapshot: ProjectSnapshot<'_>,
    target: &NavigationTarget,
) -> anyhow::Result<Option<(PathBuf, FileId, Option<Span>)>> {
    let path = snapshot.sources().path(target.file_id)?.to_path_buf();
    Ok(Some((path, target.file_id, target.span)))
}

fn to_location(
    snapshot: ProjectSnapshot<'_>,
    path: PathBuf,
    file: FileId,
    span: Option<Span>,
) -> anyhow::Result<Location> {
    let range = match span {
        Some(span) => range(snapshot.sources().line_index(file)?, span),
        None => Range {
            start: Pos { line: 0, character: 0 },
            end: Pos { line: 0, character: 0 },
        },
    };
    Ok(Location { path, range })
}

fn range(line_index: &LineIndex, span: Span) -> Range {
    let position = |offset| {
        let position = line_index.utf16_position(offset);
        Pos {
            line: position.line,
            character: position.column,
        }
    };
    Range {
        start: position(span.start),
        end: position(span.end),
    }
}

fn references(
    snapshot: ProjectSnapshot<'_>,
    context: FileContext,
    offset: u32,
    include_declaration: bool,
) -> anyhow::Result<Value> {
    let analysis = snapshot.analysis();
    let token = CancellationToken::new();
    let declaration_crates = analysis
        .goto_definition(context.crate_ref, context.file, offset)?
        .into_iter()
        .map(|target| target.crate_ref)
        .collect::<Vec<_>>();
    let targets =
        snapshot.reference_search_crates(context.crate_ref.package, &declaration_crates, &token)?;
    let selection = analysis.reference_source_selection(
        context.crate_ref,
        context.file,
        offset,
        ReferenceSearchKind::FindReferences,
    )?;
    let files = snapshot.reference_search_files(&targets, &selection, &token)?;
    let query = match files.as_deref() {
        Some(files) => ReferenceQuery::find_references_in_files(files, include_declaration),
        None => ReferenceQuery::find_references(&targets, include_declaration),
    };
    let mut seen = Vec::new();
    let mut locations = Vec::new();
    for reference in analysis.references(context.crate_ref, context.file, offset, query)? {
        let key = (reference.file_id, reference.span);
        if seen.contains(&key) {
            continue;
        }
        seen.push(key);
        let path = snapshot.sources().path(reference.file_id)?.to_path_buf();
        locations.push(to_location(
            snapshot,
            path,
            reference.file_id,
            Some(reference.span),
        )?);
    }
    locations.sort_by(|a, b| {
        a.path
            .cmp(&b.path)
            .then(a.range.start.line.cmp(&b.range.start.line))
            .then(a.range.start.character.cmp(&b.range.start.character))
    });
    Ok(serde_json::to_value(locations)?)
}
