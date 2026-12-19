mod detection;
mod edit;
mod matching;
mod novelai;
mod pdf_export;
mod prompt_scan;
mod character_preset;
mod library;
mod strip_metadata;

use detection::{DetectionOutput, DetectionProgress, PixelateJob};
use matching::{CopyJob, MatchMatrix, MatchProgress};
use pdf_export::PdfExportProgress;
use strip_metadata::{StripProgress, StripSummary};
use tauri::{Emitter, Manager};

#[tauri::command]
fn copy_files_to_clipboard(paths: Vec<String>) -> Result<(), String> {
    let mut result = Ok(());
    clipboard_win::with_clipboard_attempts(10, || {
        result = clipboard_win::raw::set_file_list_with(&paths, clipboard_win::options::DoClear);
        if result.is_ok() {
            // Windows Explorer's Paste button checks this format to decide
            // whether the clipboard holds a copy vs. a cut; without it,
            // Explorer's ribbon/command-bar Paste can stay disabled even
            // though the file list itself is genuinely on the clipboard.
            if let Some(format) = clipboard_win::raw::register_format("Preferred DropEffect") {
                const DROPEFFECT_COPY: u32 = 5;
                let _ = clipboard_win::raw::set_without_clear(
                    format.get(),
                    &DROPEFFECT_COPY.to_le_bytes(),
                );
            }
        }
    })
    .map_err(|e| e.to_string())?;
    result.map_err(|e| e.to_string())
}

#[tauri::command]
fn move_files_to_trash(paths: Vec<String>) -> Result<(), String> {
    trash::delete_all(&paths).map_err(|e| e.to_string())
}

/// Percent-decodes a header value (the path is sent with encodeURIComponent,
/// since headers have to be ASCII).
fn percent_decode(s: &str) -> Result<String, String> {
    let b = s.as_bytes();
    let mut out = Vec::with_capacity(b.len());
    let mut i = 0;
    while i < b.len() {
        if b[i] == b'%' {
            let hex = s.get(i + 1..i + 3).ok_or("Bad path encoding.")?;
            out.push(u8::from_str_radix(hex, 16).map_err(|_| "Bad path encoding.")?);
            i += 3;
        } else {
            out.push(b[i]);
            i += 1;
        }
    }
    String::from_utf8(out).map_err(|_| "Bad path encoding.".to_string())
}

/// Saves an image edited in the Edit tab. The body is the encoded image;
/// the headers say which original it belongs to (`x-path`), its format
/// (`x-ext`) and whether to replace the original (`x-overwrite: 1`, which
/// sends the original to the Recycle Bin first). Returns the path written.
#[tauri::command]
async fn edit_save_image(request: tauri::ipc::Request<'_>) -> Result<String, String> {
    let tauri::ipc::InvokeBody::Raw(bytes) = request.body() else {
        return Err("Expected the image bytes.".into());
    };
    let header = |name: &str| -> Result<String, String> {
        request
            .headers()
            .get(name)
            .and_then(|v| v.to_str().ok())
            .map(|v| v.to_string())
            .ok_or_else(|| format!("Missing {name}."))
    };
    let path = percent_decode(&header("x-path")?)?;
    let ext = header("x-ext")?;
    let overwrite = header("x-overwrite")? == "1";
    let bytes = bytes.clone();
    tauri::async_runtime::spawn_blocking(move || {
        edit::save(std::path::Path::new(&path), &ext, overwrite, &bytes).map(|p| p.to_string_lossy().into_owned())
    })
    .await
    .map_err(|e| e.to_string())?
}

#[tauri::command]
fn get_file_sizes(paths: Vec<String>) -> Vec<u64> {
    paths
        .iter()
        .map(|p| std::fs::metadata(p).map(|m| m.len()).unwrap_or(0))
        .collect()
}

/// The paths that aren't an existing file (e.g. a moved Precise Reference image).
#[tauri::command]
fn missing_files(paths: Vec<String>) -> Vec<String> {
    paths
        .into_iter()
        .filter(|p| !std::path::Path::new(p).is_file())
        .collect()
}

#[tauri::command]
async fn find_image_matches(
    app: tauri::AppHandle,
    run_id: String,
    album_paths: Vec<String>,
    source_paths: Vec<String>,
) -> MatchMatrix {
    // Explicitly off the main thread regardless of how the IPC call itself
    // was dispatched: hashing hundreds of images is CPU-bound work that
    // would otherwise make the window appear to hang.
    let progress_run_id = run_id.clone();
    tauri::async_runtime::spawn_blocking(move || {
        matching::find_matches(run_id, album_paths, source_paths, |done, total| {
            let _ = app.emit(
                "match-progress",
                MatchProgress {
                    run_id: progress_run_id.clone(),
                    done,
                    total,
                },
            );
        })
    })
    .await
    .unwrap_or_default()
}

#[tauri::command]
fn cancel_match(run_id: String) {
    matching::cancel_run(&run_id);
}

#[tauri::command]
async fn copy_files_to_folder(jobs: Vec<CopyJob>, dest_dir: String) -> Result<(), String> {
    tauri::async_runtime::spawn_blocking(move || matching::copy_files_to_folder(jobs, dest_dir))
        .await
        .map_err(|e| e.to_string())?
}

#[tauri::command]
async fn detect_bulk_images(
    app: tauri::AppHandle,
    run_id: String,
    python_path: String,
    input_dir: String,
    model_path: String,
    conf: f32,
) -> Result<DetectionOutput, String> {
    let script_path = app
        .path()
        .resolve("resources/detect.py", tauri::path::BaseDirectory::Resource)
        .map_err(|e| format!("couldn't locate bundled detect.py: {e}"))?
        .to_string_lossy()
        .to_string();

    let progress_run_id = run_id.clone();
    tauri::async_runtime::spawn_blocking(move || {
        detection::run_detection(
            python_path,
            script_path,
            input_dir,
            model_path,
            conf,
            run_id,
            |stage, done, total| {
                let _ = app.emit(
                    "detection-progress",
                    DetectionProgress {
                        run_id: progress_run_id.clone(),
                        stage: stage.to_string(),
                        done,
                        total,
                    },
                );
            },
        )
    })
    .await
    .map_err(|e| e.to_string())?
}

#[tauri::command]
fn cancel_detection(run_id: String) {
    detection::cancel_detection(&run_id);
}

#[tauri::command]
async fn apply_pixelation(
    app: tauri::AppHandle,
    run_id: String,
    jobs: Vec<PixelateJob>,
    output_dir: String,
    block_size: u32,
) -> Result<(), String> {
    tauri::async_runtime::spawn_blocking(move || {
        detection::apply_pixelation(jobs, output_dir, block_size, |done, total| {
            let _ = app.emit(
                "pixelate-progress",
                DetectionProgress {
                    run_id: run_id.clone(),
                    stage: "applying".to_string(),
                    done,
                    total,
                },
            );
        })
    })
    .await
    .map_err(|e| e.to_string())?
}

#[tauri::command]
async fn strip_metadata(app: tauri::AppHandle, run_id: String, root_dir: String) -> StripSummary {
    let progress_run_id = run_id.clone();
    tauri::async_runtime::spawn_blocking(move || {
        strip_metadata::strip_metadata_recursive(run_id, root_dir, |done, total| {
            let _ = app.emit(
                "strip-metadata-progress",
                StripProgress {
                    run_id: progress_run_id.clone(),
                    done,
                    total,
                },
            );
        })
    })
    .await
    .unwrap_or_default()
}

#[tauri::command]
fn cancel_strip_metadata(run_id: String) {
    strip_metadata::cancel_run(&run_id);
}

#[tauri::command]
async fn export_images_to_pdf(
    app: tauri::AppHandle,
    run_id: String,
    image_paths: Vec<String>,
    output_path: String,
) -> Result<bool, String> {
    let progress_run_id = run_id.clone();
    tauri::async_runtime::spawn_blocking(move || {
        pdf_export::export_images_to_pdf(run_id, image_paths, output_path, |done, total| {
            let _ = app.emit(
                "pdf-export-progress",
                PdfExportProgress {
                    run_id: progress_run_id.clone(),
                    done,
                    total,
                },
            );
        })
    })
    .await
    .map_err(|e| e.to_string())?
}

#[tauri::command]
fn cancel_pdf_export(run_id: String) {
    pdf_export::cancel_run(&run_id);
}

#[tauri::command]
async fn nai_account_status() -> Result<Option<novelai::AccountStatus>, String> {
    novelai::account_status().await
}

#[tauri::command]
async fn nai_set_token(token: String) -> Result<novelai::AccountStatus, String> {
    novelai::set_token(token).await
}

#[tauri::command]
async fn nai_clear_token() -> Result<(), String> {
    novelai::clear_token().await
}

#[tauri::command]
async fn nai_generate_batch(
    app: tauri::AppHandle,
    run_id: String,
    requests: Vec<novelai::GenerateRequest>,
    output_dir: String,
    guard_anlas: bool,
) -> Result<novelai::BatchSummary, String> {
    novelai::generate_batch(run_id, requests, output_dir, guard_anlas, |progress| {
        let _ = app.emit("nai-batch-progress", progress);
    })
    .await
}

#[tauri::command]
fn nai_cancel_batch(run_id: String) {
    novelai::cancel_batch(&run_id);
}

#[tauri::command]
async fn scan_image_prompt(path: String) -> Result<prompt_scan::ScannedPrompt, String> {
    tauri::async_runtime::spawn_blocking(move || prompt_scan::scan(&path))
        .await
        .map_err(|e| e.to_string())?
}

#[tauri::command]
async fn list_character_cards(folder: String) -> Result<Vec<character_preset::CardFile>, String> {
    tauri::async_runtime::spawn_blocking(move || character_preset::list(&folder))
        .await
        .map_err(|e| e.to_string())?
}

#[tauri::command]
async fn list_card_folders(folder: String) -> Result<Vec<String>, String> {
    tauri::async_runtime::spawn_blocking(move || character_preset::list_folders(&folder))
        .await
        .map_err(|e| e.to_string())?
}

#[tauri::command]
fn create_card_folder(folder: String, rel: String) -> Result<(), String> {
    character_preset::create_folder(&folder, &rel)
}

#[tauri::command]
fn rename_card_folder(folder: String, from: String, to: String) -> Result<(), String> {
    character_preset::rename_folder(&folder, &from, &to)
}

#[tauri::command]
fn remove_card_folder(folder: String, rel: String) -> Result<(), String> {
    character_preset::remove_folder(&folder, &rel)
}

#[tauri::command]
fn move_character_card(folder: String, card: String, to: String) -> Result<String, String> {
    character_preset::move_card(&folder, &card, &to)
}

#[tauri::command]
async fn save_character_card(
    folder: String,
    name: String,
    card: serde_json::Value,
    image: Option<String>,
    existing: Option<String>,
) -> Result<String, String> {
    tauri::async_runtime::spawn_blocking(move || {
        character_preset::save(&folder, &name, card, image.as_deref(), existing.as_deref())
    })
    .await
    .map_err(|e| e.to_string())?
}

#[tauri::command]
async fn nai_plan_director(request: novelai::DirectorRequest) -> Result<novelai::DirectorPlan, String> {
    novelai::plan_director_file(request).await
}

#[tauri::command]
async fn nai_run_director(
    run_id: String,
    request: novelai::DirectorRequest,
    output_dir: String,
    guard_anlas: bool,
) -> Result<novelai::DirectorOutcome, String> {
    novelai::run_director(run_id, request, output_dir, guard_anlas).await
}

#[tauri::command]
async fn nai_encode_vibe(
    run_id: String,
    path: String,
    model: String,
    information_extracted: f64,
    out_dir: String,
) -> Result<novelai::EncodedVibe, String> {
    novelai::encode_vibe(run_id, path, model, information_extracted, out_dir).await
}

#[tauri::command]
async fn list_vibe_files(dir: String) -> Result<Vec<String>, String> {
    tauri::async_runtime::spawn_blocking(move || novelai::list_vibe_files(&dir))
        .await
        .map_err(|e| e.to_string())?
}

/// Strips metadata from the given files in place (a workflow plan's last step).
#[tauri::command]
async fn strip_metadata_files(paths: Vec<String>) -> Result<(), String> {
    tauri::async_runtime::spawn_blocking(move || {
        paths.iter().try_for_each(|p| strip_metadata::strip_one(std::path::Path::new(p)))
    })
    .await
    .map_err(|e| e.to_string())?
}

#[tauri::command]
fn nai_estimate_costs(
    requests: Vec<novelai::GenerateRequest>,
    account: Option<novelai::AccountStatus>,
) -> Vec<novelai::CostEstimate> {
    requests.iter().map(|r| novelai::estimate_cost(r, account.as_ref())).collect()
}

#[tauri::command]
async fn nai_read_image_metadata(path: String) -> Result<novelai::ImportedSettings, String> {
    novelai::read_image_metadata(path).await
}

#[tauri::command]
async fn nai_read_prompt_file(path: String) -> Result<Vec<String>, String> {
    novelai::read_prompt_file(path).await
}

#[tauri::command]
async fn nai_read_vibe_file(path: String) -> Result<Vec<novelai::VibeInfo>, String> {
    novelai::read_vibe_file(path).await
}

#[tauri::command]
async fn nai_scan_upscale(path: String, is_folder: bool) -> Result<novelai::UpscaleScan, String> {
    novelai::scan_for_upscale(path, is_folder).await
}

#[tauri::command]
async fn nai_scan_upscale_files(paths: Vec<String>) -> Result<novelai::UpscaleScan, String> {
    novelai::scan_files_for_upscale(paths).await
}

#[tauri::command]
async fn nai_upscale_batch(
    app: tauri::AppHandle,
    run_id: String,
    paths: Vec<String>,
    output_dir: String,
) -> Result<novelai::UpscaleSummary, String> {
    novelai::upscale_batch(run_id, paths, output_dir, |progress| {
        let _ = app.emit("nai-upscale-progress", progress);
    })
    .await
}

// The project's `wildcards` folder, where prompt files live by default. Its
// path is fixed when the app is built: this is a single-user tool built from
// its own project folder. Created if it's missing.
fn wildcards_path() -> Result<std::path::PathBuf, String> {
    let dir = std::path::Path::new(env!("CARGO_MANIFEST_DIR"))
        .parent()
        .ok_or("the project folder isn't known")?
        .join("wildcards");
    std::fs::create_dir_all(&dir).map_err(|e| format!("couldn't create {}: {e}", dir.display()))?;
    Ok(dir)
}

#[tauri::command]
async fn library_read(folder: String, sub: String, name: String) -> Result<serde_json::Value, String> {
    tauri::async_runtime::spawn_blocking(move || library::read(&folder, &sub, &name))
        .await
        .map_err(|e| e.to_string())?
}

#[tauri::command]
async fn library_write(folder: String, sub: String, name: String, value: serde_json::Value) -> Result<String, String> {
    tauri::async_runtime::spawn_blocking(move || library::write(&folder, &sub, &name, &value))
        .await
        .map_err(|e| e.to_string())?
}

#[tauri::command]
async fn library_list(folder: String, sub: String) -> Result<Vec<String>, String> {
    tauri::async_runtime::spawn_blocking(move || library::list(&folder, &sub))
        .await
        .map_err(|e| e.to_string())?
}

#[tauri::command]
async fn write_prompt_file(path: String, lines: Vec<String>) -> Result<(), String> {
    tauri::async_runtime::spawn_blocking(move || library::write_prompt_file(&path, &lines))
        .await
        .map_err(|e| e.to_string())?
}

#[tauri::command]
async fn list_wildcard_files(dir: String) -> Result<Vec<library::WildcardFile>, String> {
    tauri::async_runtime::spawn_blocking(move || library::list_wildcards(&dir))
        .await
        .map_err(|e| e.to_string())?
}

#[tauri::command]
fn wildcards_dir() -> Result<String, String> {
    Ok(wildcards_path()?.to_string_lossy().into_owned())
}

#[tauri::command]
fn open_wildcards_dir() -> Result<(), String> {
    std::process::Command::new("explorer.exe")
        .arg(wildcards_path()?)
        .spawn()
        .map(|_| ())
        .map_err(|e| format!("couldn't open Explorer: {e}"))
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    tauri::Builder::default()
        .plugin(tauri_plugin_store::Builder::new().build())
        .plugin(tauri_plugin_fs::init())
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_opener::init())
        .invoke_handler(tauri::generate_handler![
            copy_files_to_clipboard,
            move_files_to_trash,
            get_file_sizes,
            missing_files,
            edit_save_image,
            find_image_matches,
            cancel_match,
            copy_files_to_folder,
            detect_bulk_images,
            cancel_detection,
            apply_pixelation,
            strip_metadata,
            cancel_strip_metadata,
            export_images_to_pdf,
            cancel_pdf_export,
            nai_account_status,
            nai_set_token,
            nai_clear_token,
            nai_generate_batch,
            nai_cancel_batch,
            nai_estimate_costs,
            strip_metadata_files,
            nai_encode_vibe,
            list_vibe_files,
            nai_plan_director,
            nai_run_director,
            nai_read_image_metadata,
            scan_image_prompt,
            list_character_cards,
            save_character_card,
            list_card_folders,
            create_card_folder,
            rename_card_folder,
            remove_card_folder,
            move_character_card,
            nai_read_prompt_file,
            nai_read_vibe_file,
            nai_scan_upscale,
            nai_scan_upscale_files,
            nai_upscale_batch,
            wildcards_dir,
            library_read,
            library_write,
            library_list,
            list_wildcard_files,
            write_prompt_file,
            open_wildcards_dir
        ])
        .run(tauri::generate_context!())
        .expect("error while running tauri application");
}
