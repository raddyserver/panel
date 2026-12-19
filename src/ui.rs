use std::borrow::Cow;

use axum::{
    body::Bytes,
    http::{StatusCode, Uri, header},
    response::{IntoResponse, Response},
};
use rust_embed::Embed;

#[derive(Embed)]
#[folder = "web/dist"]
#[exclude = ".DS_Store"]
#[exclude = "*.DS_Store"]
struct WebAssets;

pub async fn serve_spa(uri: Uri) -> Response {
    let path = uri.path().trim_start_matches('/');
    let requested = if path.is_empty() { "index.html" } else { path };

    if let Some(asset) = WebAssets::get(requested) {
        return asset_response(requested, cow_to_bytes(asset.data));
    }
    // SPA client-side route fallback (never hijack /api or /api/*)
    if requested != "api"
        && !requested.starts_with("api/")
        && let Some(index) = WebAssets::get("index.html")
    {
        return asset_response("index.html", cow_to_bytes(index.data));
    }
    StatusCode::NOT_FOUND.into_response()
}

fn cow_to_bytes(data: Cow<'static, [u8]>) -> Bytes {
    match data {
        Cow::Borrowed(slice) => Bytes::from_static(slice),
        Cow::Owned(vec) => Bytes::from(vec),
    }
}

fn asset_response(path: &str, data: Bytes) -> Response {
    let mime = mime_guess::from_path(path).first_or_octet_stream();
    let cache = if path == "index.html" {
        "no-cache"
    } else if path.starts_with("assets/") {
        "public, max-age=31536000, immutable"
    } else {
        "public, max-age=3600"
    };
    (
        StatusCode::OK,
        [
            (header::CONTENT_TYPE, mime.as_ref().to_owned()),
            (header::CACHE_CONTROL, cache.to_owned()),
        ],
        data,
    )
        .into_response()
}
