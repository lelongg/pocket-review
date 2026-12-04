use std::collections::HashMap;
fn parse(s: &str) -> anyhow::Result<serde_json::Value> {
    let v: serde_json::Value = serde_json::from_str(s)?;
    Ok(v)
}
fn main() {
    let re = regex::Regex::new(r"\d+").unwrap();
    let mut m: HashMap<String, usize> = HashMap::new();
    m.insert("a".into(), re.find_iter("1 2 3").count());
    let v = parse("{}").unwrap();
    println!("{:?} {:?}", m, v);
}
