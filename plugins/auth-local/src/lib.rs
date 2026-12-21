use argon2::{password_hash::SaltString, Argon2, PasswordHash, PasswordHasher, PasswordVerifier};
use extism_pdk::*;
use studio_plugin::{self as host, Request, Response};

const INVALID_EMAIL: &str = "请填写有效的邮箱。";
const EMAIL_TAKEN: &str = "这个邮箱已经注册。";
const SIGN_IN_FAILED: &str = "邮箱或密码不正确。";

#[plugin_fn]
pub fn apply(_: ()) -> FnResult<()> {
    // With registration off only the administrator adds accounts, through the members dialog.
    let registration = host::config_json()?["registration"]
        .as_bool()
        .ok_or_else(|| Error::msg("auth-local config requires boolean registration"))?;
    let mut entry = serde_json::json!({"id":"local","label":"账号密码","kind":"password","path":"/login","passwordPath":"/password","createPath":"/users"});
    let mut public = vec![("POST", "/login", "login")];
    if registration {
        entry["registerPath"] = "/register".into();
        public.push(("POST", "/register", "register"));
    }
    host::register(
        entry,
        &public,
        &[
            ("POST", "/password", "password"),
            ("POST", "/users", "create_user"),
        ],
    )?;
    Ok(())
}
#[plugin_fn]
pub fn hash_password(password: String) -> FnResult<String> {
    Ok(password_digest(&password)?)
}
fn password_digest(password: &str) -> Result<String, Error> {
    let salt =
        SaltString::encode_b64(&host::random::<16>()?).map_err(|e| Error::msg(e.to_string()))?;
    Ok(Argon2::default()
        .hash_password(password.as_bytes(), &salt)
        .map_err(|e| Error::msg(e.to_string()))?
        .to_string())
}
fn set_password(key: &str, password: &str) -> Result<(), Error> {
    host::put(key, password_digest(password)?.as_bytes())
}
fn matches_password(bytes: &[u8], password: &str) -> Result<bool, Error> {
    let hash =
        PasswordHash::new(std::str::from_utf8(bytes)?).map_err(|e| Error::msg(e.to_string()))?;
    Ok(Argon2::default()
        .verify_password(password.as_bytes(), &hash)
        .is_ok())
}
fn key(subject: &str) -> String {
    format!("user:{subject}")
}
fn field<'a>(form: &'a std::collections::BTreeMap<String, String>, name: &str) -> Option<&'a str> {
    form.get(name)
        .map(String::as_str)
        .filter(|v| !v.trim().is_empty())
}

/// Creates the account and returns None, or returns the error response.
fn new_account(email: &str, password: &str) -> Result<Option<Response>, Error> {
    let key = key(email);
    if host::get(&key)?.is_some() {
        return Ok(Some(host::error(409, EMAIL_TAKEN)));
    }
    set_password(&key, password)?;
    Ok(None)
}
#[plugin_fn]
pub fn register(Json(req): Json<Request>) -> FnResult<Response> {
    let form = host::form(&req.body)?;
    let (Some(name), Some(email), Some(password)) = (
        field(&form, "name"),
        field(&form, "email"),
        form.get("password").filter(|v| !v.is_empty()),
    ) else {
        return Ok(host::error(400, "请填写名称、邮箱和密码。"));
    };
    let Some(email) = host::normalize_email(email) else {
        return Ok(host::error(400, INVALID_EMAIL));
    };
    if let Some(rejected) = new_account(&email, password)? {
        return Ok(rejected);
    }
    host::sign_in("local", &email, name.trim(), Some(&email))?;
    Ok(host::redirect("/"))
}
#[plugin_fn]
pub fn create_user(Json(req): Json<Request>) -> FnResult<Response> {
    let form = host::form(&req.body)?;
    let (Some(email), Some(password)) = (
        field(&form, "email"),
        form.get("password").filter(|v| !v.is_empty()),
    ) else {
        return Ok(host::error(400, "请填写邮箱和密码。"));
    };
    let Some(email) = host::normalize_email(email) else {
        return Ok(host::error(400, INVALID_EMAIL));
    };
    if let Some(rejected) = new_account(&email, password)? {
        return Ok(rejected);
    }
    let name = field(&form, "name")
        .map(str::trim)
        .unwrap_or_else(|| email.split('@').next().unwrap_or_default());
    host::create_author("local", &email, name, &email)?;
    Ok(host::response(201, "账号已创建。"))
}

/// Accounts from before email sign-in keep their username as subject, so a value
/// that is not an email is looked up as such a username.
#[plugin_fn]
pub fn login(Json(req): Json<Request>) -> FnResult<Response> {
    let form = host::form(&req.body)?;
    let (Some(input), Some(password)) = (
        field(&form, "email"),
        form.get("password").filter(|v| !v.is_empty()),
    ) else {
        return Ok(host::error(400, "请填写邮箱和密码。"));
    };
    let email = host::normalize_email(input);
    let subject = email.clone().unwrap_or_else(|| input.trim().to_owned());
    let Some(saved) = host::get(&key(&subject))? else {
        if email.is_none() {
            return Ok(host::error(400, INVALID_EMAIL));
        }
        return Ok(host::error(401, SIGN_IN_FAILED));
    };
    if !matches_password(&saved, password)? {
        return Ok(host::error(401, SIGN_IN_FAILED));
    }
    host::sign_in("local", &subject, &subject, email.as_deref())?;
    Ok(host::redirect("/"))
}
#[plugin_fn]
pub fn password(Json(req): Json<Request>) -> FnResult<Response> {
    let form = host::form(&req.body)?;
    let (Some(current), Some(next)) = (
        form.get("current").filter(|v| !v.is_empty()),
        form.get("next").filter(|v| !v.is_empty()),
    ) else {
        return Ok(host::error(400, "请输入当前密码和新密码。"));
    };
    let Some(subject) = host::subject("local")? else {
        return Ok(host::error(403, "当前作者没有本地账号。"));
    };
    let key = key(&subject);
    let saved = host::get(&key)?.ok_or_else(|| Error::msg("local identity has no password"))?;
    if !matches_password(&saved, current)? {
        return Ok(host::error(401, "当前密码不正确。"));
    }
    set_password(&key, next)?;
    Ok(host::response(200, "密码已更新。"))
}
