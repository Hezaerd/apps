fn main() {
    println!("cargo:rerun-if-changed=assets/brand/glint.ico");
    winresource::WindowsResource::new()
        .set_icon("assets/brand/glint.ico")
        .compile()
        .expect("embed the executable icon");
}
