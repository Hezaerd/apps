fn main() {
    println!("cargo:rerun-if-changed=assets/brand/aperture.ico");
    winresource::WindowsResource::new()
        .set_icon("assets/brand/aperture.ico")
        .compile()
        .expect("embed the executable icon");
}
