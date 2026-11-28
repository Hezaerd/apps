fn main() {
    println!("cargo:rerun-if-changed=assets/brand/aperture.ico");
    winresource::WindowsResource::new()
        .set_icon_with_id("assets/brand/aperture.ico", "1")
        .compile()
        .expect("embed the executable icon");
}
