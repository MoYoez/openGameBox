use base64::{engine::general_purpose::URL_SAFE_NO_PAD as B64, Engine};
use extism_pdk::*;
use rsa::{
    pkcs1v15::{Signature, VerifyingKey},
    signature::Verifier,
    BigUint, RsaPublicKey,
};
use serde_json::{json, Value};
use sha2::{Digest, Sha256};
use studio_plugin::{self as h, Request, Response};
#[plugin_fn]
pub fn apply(_: ()) -> FnResult<()> {
    let cfg = h::config_json()?;
    for k in ["issuer", "clientId", "clientSecret"] {
        h::field(&cfg, k)?;
    }
    h::register(
        serde_json::json!({"id":"oidc","label":"OpenID Connect","kind":"redirect","path":"/start"}),
        &[("GET", "/start", "start"), ("GET", "/callback", "callback")],
        &[],
    )?;
    Ok(())
}
fn discovery(issuer: &str) -> Result<Value, Error> {
    let metadata = h::remote(
        "GET",
        &format!(
            "{}/.well-known/openid-configuration",
            issuer.trim_end_matches('/')
        ),
        None,
        None,
    )?;
    if metadata["issuer"] != issuer {
        return Err(Error::msg("OIDC issuer mismatch"));
    }
    Ok(metadata)
}
#[plugin_fn]
pub fn start(Json(req): Json<Request>) -> FnResult<Response> {
    let cfg = h::config_json()?;
    let meta = discovery(h::field(&cfg, "issuer")?)?;
    let callback = h::callback_uri(&req, "oidc", &cfg)?;
    let verifier = B64.encode(h::random::<32>()?);
    let challenge = B64.encode(Sha256::digest(verifier.as_bytes()));
    let state = h::new_state(&serde_json::to_vec(
        &json!({"verifier":verifier,"redirect":callback}),
    )?)?;
    let url = h::oauth_url(
        h::field(&meta, "authorization_endpoint")?,
        &[
            ("client_id", h::field(&cfg, "clientId")?),
            ("scope", "openid profile email"),
            ("response_type", "code"),
            ("redirect_uri", &callback),
            ("state", &state),
            ("code_challenge_method", "S256"),
            ("code_challenge", &challenge),
        ],
    )?;
    let mut res = h::redirect(&url);
    res.0["headers"]["Set-Cookie"] = h::state_cookie("oidc", &state).into();
    Ok(res)
}
fn verify(token: &str, keys: &Value, issuer: &str, client: &str) -> Result<Value, Error> {
    let parts: Vec<_> = token.split('.').collect();
    if parts.len() != 3 {
        return Err(Error::msg("invalid JWT"));
    }
    let header: Value = serde_json::from_slice(&B64.decode(parts[0])?)?;
    if header["alg"] != "RS256" {
        return Err(Error::msg("expected RS256"));
    }
    let jwks = keys["keys"]
        .as_array()
        .ok_or_else(|| Error::msg("missing keys"))?;
    let mut matching = jwks.iter().filter(|k| {
        k["kty"] == "RSA"
            && (header["kid"].is_null() || k["kid"] == header["kid"])
            && (k["use"].is_null() || k["use"] == "sig")
            && (k["alg"].is_null() || k["alg"] == "RS256")
    });
    let key = matching
        .next()
        .ok_or_else(|| Error::msg("missing signing key"))?;
    if matching.next().is_some() {
        return Err(Error::msg("ambiguous signing key"));
    }
    let big = |key: &Value, name: &str| -> Result<BigUint, Error> {
        Ok(BigUint::from_bytes_be(&B64.decode(h::field(key, name)?)?))
    };
    let pk =
        RsaPublicKey::new(big(key, "n")?, big(key, "e")?).map_err(|e| Error::msg(e.to_string()))?;
    let sig = Signature::try_from(B64.decode(parts[2])?.as_slice())
        .map_err(|e| Error::msg(e.to_string()))?;
    VerifyingKey::<Sha256>::new(pk)
        .verify(format!("{}.{}", parts[0], parts[1]).as_bytes(), &sig)
        .map_err(|e| Error::msg(e.to_string()))?;
    let claims: Value = serde_json::from_slice(&B64.decode(parts[1])?)?;
    let audience = &claims["aud"];
    let audiences = audience.as_array();
    let matched = audience == client || audiences.is_some_and(|v| v.iter().any(|a| a == client));
    if claims["iss"] != issuer
        || !matched
        || claims["exp"]
            .as_u64()
            .ok_or_else(|| Error::msg("missing exp"))?
            <= h::unix_time()?
    {
        return Err(Error::msg("invalid ID token claims"));
    }
    if (!claims["azp"].is_null() || audiences.is_some_and(|a| a.len() > 1))
        && claims["azp"] != client
    {
        return Err(Error::msg("invalid authorized party"));
    }
    Ok(claims)
}
#[plugin_fn]
pub fn callback(Json(req): Json<Request>) -> FnResult<Response> {
    let Some(saved) = h::take_state(&req, "oidc")? else {
        return Ok(h::error(401, "登录状态无效。"));
    };
    let Some(code) = req.query.get("code") else {
        return Ok(h::error(401, "授权码缺失。"));
    };
    let flow: Value = serde_json::from_slice(&saved)?;
    let cfg = h::config_json()?;
    let issuer = h::field(&cfg, "issuer")?;
    let client = h::field(&cfg, "clientId")?;
    let meta = discovery(issuer)?;
    let secret = h::field(&cfg, "clientSecret")?;
    let mut fields = vec![
        ("grant_type", "authorization_code"),
        ("code", code),
        ("redirect_uri", h::field(&flow, "redirect")?),
        ("code_verifier", h::field(&flow, "verifier")?),
    ];
    let methods = meta.get("token_endpoint_auth_methods_supported");
    let supports = |method: &str| {
        methods
            .and_then(Value::as_array)
            .is_some_and(|list| list.iter().any(|item| item == method))
    };
    let authorization = if methods.is_none() || supports("client_secret_basic") {
        Some(h::basic_auth(client, secret))
    } else if supports("client_secret_post") {
        fields.extend([("client_id", client), ("client_secret", secret)]);
        None
    } else {
        return Err(Error::msg("unsupported token endpoint authentication method").into());
    };
    let token = h::remote(
        "POST",
        h::field(&meta, "token_endpoint")?,
        Some(h::encode_form(&fields)),
        authorization.as_deref(),
    )?;
    let keys = h::remote("GET", h::field(&meta, "jwks_uri")?, None, None)?;
    let Some(jwt) = token["id_token"].as_str() else {
        return Ok(h::error(401, "缺少身份令牌。"));
    };
    let Ok(claims) = verify(jwt, &keys, issuer, client) else {
        return Ok(h::error(401, "身份令牌校验失败。"));
    };
    let subject = h::field(&claims, "sub")?;
    let email = claims["email"]
        .as_str()
        .filter(|_| claims["email_verified"] == true)
        .and_then(h::normalize_email);
    h::sign_in(
        issuer,
        subject,
        claims["name"].as_str().unwrap_or(subject),
        email.as_deref(),
    )?;
    Ok(h::redirect("/"))
}
