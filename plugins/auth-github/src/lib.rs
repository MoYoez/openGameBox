use extism_pdk::*;
use studio_plugin::{self as h, Request, Response};
#[plugin_fn]
pub fn apply(_: ()) -> FnResult<()> {
    let cfg = h::config_json()?;
    h::field(&cfg, "clientId")?;
    h::field(&cfg, "clientSecret")?;
    h::register(
        serde_json::json!({"id":"github","label":"GitHub","kind":"redirect","path":"/start"}),
        &[("GET", "/start", "start"), ("GET", "/callback", "callback")],
        &[],
    )?;
    Ok(())
}
#[plugin_fn]
pub fn start(Json(req): Json<Request>) -> FnResult<Response> {
    let cfg = h::config_json()?;
    let callback = h::callback_uri(&req, "github", &cfg)?;
    let state = h::new_state(callback.as_bytes())?;
    let url = h::oauth_url(
        "https://github.com/login/oauth/authorize",
        &[
            ("client_id", h::field(&cfg, "clientId")?),
            ("redirect_uri", &callback),
            ("scope", "user:email"),
            ("state", &state),
        ],
    )?;
    let mut res = h::redirect(&url);
    res.0["headers"]["Set-Cookie"] = h::state_cookie("github", &state).into();
    Ok(res)
}
#[plugin_fn]
pub fn callback(Json(req): Json<Request>) -> FnResult<Response> {
    let Some(saved) = h::take_state(&req, "github")? else {
        return Ok(h::error(401, "登录状态无效。"));
    };
    let Some(code) = req.query.get("code") else {
        return Ok(h::error(401, "授权码缺失。"));
    };
    let cfg = h::config_json()?;
    let body = h::encode_form(&[
        ("client_id", h::field(&cfg, "clientId")?),
        ("client_secret", h::field(&cfg, "clientSecret")?),
        ("code", code),
        ("redirect_uri", std::str::from_utf8(&saved)?),
    ]);
    let token = h::remote(
        "POST",
        "https://github.com/login/oauth/access_token",
        Some(body),
        None,
    )?;
    let Some(access) = token["access_token"].as_str() else {
        return Ok(h::error(401, "GitHub 未签发访问令牌。"));
    };
    let user = h::remote(
        "GET",
        "https://api.github.com/user",
        None,
        Some(&format!("Bearer {access}")),
    )?;
    let subject = user["id"]
        .as_u64()
        .ok_or_else(|| Error::msg("missing GitHub id"))?
        .to_string();
    let emails = h::remote(
        "GET",
        "https://api.github.com/user/emails",
        None,
        Some(&format!("Bearer {access}")),
    )?;
    let email = emails
        .as_array()
        .ok_or_else(|| Error::msg("invalid GitHub email list"))?
        .iter()
        .find(|e| e["primary"] == true && e["verified"] == true)
        .and_then(|e| e["email"].as_str())
        .and_then(h::normalize_email);
    h::sign_in(
        "github",
        &subject,
        h::field(&user, "login")?,
        email.as_deref(),
    )?;
    Ok(h::redirect("/"))
}
