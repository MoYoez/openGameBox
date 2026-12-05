use base64::{
    engine::general_purpose::{STANDARD, URL_SAFE_NO_PAD},
    Engine,
};
use extism_pdk::*;
use serde::Deserialize;
use serde_json::{json, Value};
use std::collections::BTreeMap;
use url::Url;

#[host_fn]
extern "ExtismHost" {
    fn ctx_inject(input: Json<Value>);
    fn ctx_route(input: Json<Value>);
    fn ctx_login_entry(input: Json<Value>);
    fn store_get(input: Json<Value>) -> Json<Value>;
    fn store_put(input: Json<Value>);
    fn store_delete(input: Json<Value>);
    fn auth_sign_in(input: Json<Value>) -> Json<Value>;
    fn auth_create_author(input: Json<Value>);
    fn auth_current(input: Json<Value>) -> Json<Value>;
}

#[link(wasm_import_module = "wasi_snapshot_preview1")]
extern "C" {
    fn random_get(buf: *mut u8, len: usize) -> u32;
    fn clock_time_get(clock: u32, precision: u64, time: *mut u64) -> u32;
}
pub fn random<const N: usize>() -> Result<[u8; N], Error> {
    let mut buf = [0u8; N];
    if unsafe { random_get(buf.as_mut_ptr(), N) } != 0 {
        return Err(Error::msg("WASI random_get failed"));
    }
    Ok(buf)
}
pub fn unix_time() -> Result<u64, Error> {
    let mut ns = 0;
    if unsafe { clock_time_get(0, 1, &mut ns) } != 0 {
        return Err(Error::msg("WASI clock_time_get failed"));
    }
    Ok(ns / 1_000_000_000)
}
#[derive(Deserialize)]
pub struct Request {
    pub query: BTreeMap<String, String>,
    pub headers: BTreeMap<String, String>,
    pub body: String,
}
pub type Response = Json<Value>;
pub fn field<'a>(v: &'a Value, k: &str) -> Result<&'a str, Error> {
    v[k].as_str()
        .filter(|x| !x.is_empty())
        .ok_or_else(|| Error::msg(format!("missing {k}")))
}
pub fn config_json() -> Result<Value, Error> {
    let text = config::get("config")?.ok_or_else(|| Error::msg("missing config"))?;
    Ok(serde_json::from_str(&text)?)
}
pub fn register(
    entry: Value,
    public: &[(&str, &str, &str)],
    authenticated: &[(&str, &str, &str)],
) -> Result<(), Error> {
    unsafe {
        ctx_inject(Json(json!(["store", "auth"])))?;
        for (routes, needs_session) in [(public, false), (authenticated, true)] {
            for (method, path, export) in routes {
                ctx_route(Json(
                    json!({"method":method,"path":path,"export":export,"authenticated":needs_session}),
                ))?;
            }
        }
        ctx_login_entry(Json(entry))?;
    }
    Ok(())
}
pub fn get(key: &str) -> Result<Option<Vec<u8>>, Error> {
    let val = unsafe { store_get(Json(json!({"key":key})))? }.0;
    Ok(val["value"]
        .as_str()
        .map(|v| STANDARD.decode(v))
        .transpose()?)
}
pub fn put(key: &str, value: &[u8]) -> Result<(), Error> {
    unsafe {
        store_put(Json(json!({"key":key,"value":STANDARD.encode(value)})))?;
    }
    Ok(())
}
/// `email` is the provider's verified address, if it has one.
pub fn sign_in(
    provider: &str,
    subject: &str,
    name: &str,
    email: Option<&str>,
) -> Result<(), Error> {
    unsafe {
        auth_sign_in(Json(
            json!({"provider":provider,"subject":subject,"name":name,"email":email.unwrap_or("")}),
        ))?;
    }
    Ok(())
}
pub fn create_author(provider: &str, subject: &str, name: &str, email: &str) -> Result<(), Error> {
    unsafe {
        auth_create_author(Json(
            json!({"provider":provider,"subject":subject,"name":name,"email":email}),
        ))?;
    }
    Ok(())
}
/// Trims and lowercases an address with one @ and a dotted domain, the same rule as the core.
pub fn normalize_email(input: &str) -> Option<String> {
    let email = input.trim().to_lowercase();
    let (local, domain) = email.split_once('@')?;
    let valid = !local.is_empty()
        && domain.contains('.')
        && !domain.starts_with('.')
        && !domain.ends_with('.')
        && !domain.contains('@')
        && !email.chars().any(char::is_whitespace);
    valid.then_some(email)
}
pub fn error(status: u16, message: &str) -> Response {
    response(status, message)
}
pub fn subject(provider: &str) -> Result<Option<String>, Error> {
    let current = unsafe { auth_current(Json(json!({})))? }.0;
    let identities = current["identities"]
        .as_array()
        .ok_or_else(|| Error::msg("missing identities"))?;
    Ok(identities
        .iter()
        .find(|i| i["provider"] == provider)
        .and_then(|i| i["subject"].as_str())
        .map(str::to_owned))
}
pub fn response(status: u16, message: &str) -> Response {
    let body = json!({"status":status,"message":message,"data":null}).to_string();
    Json(
        json!({"status":status,"headers":{"Content-Type":"application/json; charset=utf-8"},"body":STANDARD.encode(body)}),
    )
}
pub fn redirect(location: &str) -> Response {
    Json(json!({"status":302,"headers":{"Location":location},"body":""}))
}
pub fn form(body: &str) -> Result<BTreeMap<String, String>, Error> {
    Ok(url::form_urlencoded::parse(&STANDARD.decode(body)?)
        .into_owned()
        .collect())
}
pub fn encode_form(fields: &[(&str, &str)]) -> String {
    url::form_urlencoded::Serializer::new(String::new())
        .extend_pairs(fields.iter().copied())
        .finish()
}
pub fn basic_auth(client: &str, secret: &str) -> String {
    let credentials = encode_form(&[(client, secret)]).replacen('=', ":", 1);
    format!("Basic {}", STANDARD.encode(credentials))
}
pub fn oauth_url(base: &str, fields: &[(&str, &str)]) -> Result<String, Error> {
    let mut url = Url::parse(base)?;
    url.query_pairs_mut().extend_pairs(fields.iter().copied());
    Ok(url.into())
}
pub fn callback_uri(r: &Request, id: &str, cfg: &Value) -> Result<String, Error> {
    if let Some(uri) = cfg["redirectUri"].as_str() {
        return Ok(uri.to_owned());
    }
    Ok(format!(
        "{}://{}/v1/plugins/auth-{id}/callback",
        r.headers
            .get("x-forwarded-proto")
            .ok_or_else(|| Error::msg("missing scheme"))?,
        r.headers
            .get("host")
            .ok_or_else(|| Error::msg("missing host"))?
    ))
}
pub fn new_state(value: &[u8]) -> Result<String, Error> {
    let s = URL_SAFE_NO_PAD.encode(random::<32>()?);
    put(&format!("state:{s}"), value)?;
    Ok(s)
}
pub fn state_cookie(id: &str, state: &str) -> String {
    format!("ogb_{id}_state={state}; Path=/v1/plugins/auth-{id}/callback; HttpOnly; SameSite=Lax")
}
pub fn take_state(req: &Request, id: &str) -> Result<Option<Vec<u8>>, Error> {
    let Some(state) = req.query.get("state") else {
        return Ok(None);
    };
    let cookie = format!("ogb_{id}_state={state}");
    if !req
        .headers
        .get("cookie")
        .is_some_and(|v| v.split(';').any(|v| v.trim() == cookie))
    {
        return Ok(None);
    }
    let key = format!("state:{state}");
    let record = get(&key)?;
    if record.is_some() {
        unsafe {
            store_delete(Json(json!({"key":key})))?;
        }
    }
    Ok(record)
}
pub fn remote(
    method: &str,
    url: &str,
    body: Option<String>,
    authorization: Option<&str>,
) -> Result<Value, Error> {
    let mut req = HttpRequest::new(url)
        .with_method(method)
        .with_header("Accept", "application/json")
        .with_header("User-Agent", "openGameBox");
    if body.is_some() {
        req = req.with_header("Content-Type", "application/x-www-form-urlencoded")
    }
    if let Some(value) = authorization {
        req = req.with_header("Authorization", value)
    }
    let res = http::request(&req, body)?;
    if !(200..300).contains(&res.status_code()) {
        return Err(Error::msg(format!("provider HTTP {}", res.status_code())));
    }
    Ok(serde_json::from_slice(&res.body())?)
}
