fn main() {
    let models = ["PP-OCRv6_det_small.onnx", "PP-OCRv6_rec_medium.onnx"];
    for model in models {
        let path = format!("models/{model}");
        println!("cargo:rerun-if-changed={path}");
        if !std::path::Path::new(&path).is_file() {
            eprintln!("Missing {path}. Run scripts/fetch-models.ps1.");
            std::process::exit(1);
        }
    }
    println!("cargo:rerun-if-changed=assets/brand/aperture.ico");
    winresource::WindowsResource::new()
        .set_icon_with_id("assets/brand/aperture.ico", "1")
        .compile()
        .expect("embed the executable icon");
}
