param([switch]$StageOnly)

$ErrorActionPreference = 'Stop'
$root = Split-Path -Parent $PSScriptRoot

Push-Location -LiteralPath $root
try {
    $metadata = cargo metadata --no-deps --format-version 1
    if ($LASTEXITCODE -ne 0) { throw 'cargo metadata failed.' }
    $metadata = $metadata | ConvertFrom-Json
} finally {
    Pop-Location
}

$version = ($metadata.packages | Where-Object { $_.name -eq 'aperture' }).version
if ($version -notmatch '^\d+\.\d+\.\d+$') {
    throw "Cargo.toml version '$version' must have the form x.y.z for a Store MSIX."
}
if ($version.StartsWith('0.')) {
    throw "Cargo.toml version '$version' has major version 0. A Microsoft Store MSIX requires a nonzero major version."
}

$registeredRoot = (Get-ItemProperty -LiteralPath 'HKLM:\SOFTWARE\Microsoft\Windows Kits\Installed Roots' -ErrorAction SilentlyContinue).KitsRoot10
$defaultRoot = Join-Path ([Environment]::GetEnvironmentVariable('ProgramFiles(x86)')) 'Windows Kits\10'
$kitsRoots = @($registeredRoot, $defaultRoot) | Where-Object { $_ }
$required = @('makepri.exe')
if (-not $StageOnly) { $required += 'makeappx.exe' }
$sdk = $kitsRoots |
    ForEach-Object { Get-ChildItem -LiteralPath (Join-Path $_ 'bin') -Directory -ErrorAction SilentlyContinue } |
    Where-Object { $_.Name -match '^\d+\.\d+\.\d+\.\d+$' } |
    Sort-Object { [version]$_.Name } -Descending |
    ForEach-Object { Join-Path $_.FullName 'x64' } |
    Where-Object {
        $bin = $_
        @($required | Where-Object { -not (Test-Path -LiteralPath (Join-Path $bin $_) -PathType Leaf) }).Count -eq 0
    } |
    Select-Object -First 1
if (-not $sdk) {
    throw "Windows SDK tools ($($required -join ', ')) were not found together in an x64 SDK bin folder under $($kitsRoots -join ', ')."
}

$exe = Join-Path $metadata.target_directory 'release\aperture.exe'
if (-not (Test-Path -LiteralPath $exe -PathType Leaf)) {
    throw "Aperture release build was not found at '$exe'. Run cargo build --release with the x64 toolchain."
}
$binary = [System.IO.BinaryReader]::new([System.IO.File]::OpenRead($exe))
try {
    $binary.BaseStream.Position = 0x3c
    $binary.BaseStream.Position = $binary.ReadInt32()
    if ($binary.ReadUInt32() -ne 0x00004550 -or $binary.ReadUInt16() -ne 0x8664) {
        throw "Aperture release build at '$exe' must be an x64 Windows executable."
    }
} finally {
    $binary.Dispose()
}

$installer = Join-Path $root 'installer'
$dist = Join-Path $root 'dist'
$layout = Join-Path $dist 'msix-layout'
$assets = Join-Path $layout 'Assets'
New-Item -ItemType Directory -Force -Path $assets | Out-Null
$sourceLogos = Get-ChildItem -LiteralPath (Join-Path $installer 'Assets') -File -Filter '*.png'
$sourceLogos | Copy-Item -Destination $assets -Force
Get-ChildItem -LiteralPath $assets -File -Filter '*.png' |
    Where-Object { $_.Name -notin $sourceLogos.Name } |
    ForEach-Object { Remove-Item -LiteralPath $_.FullName }

Copy-Item -LiteralPath $exe -Destination (Join-Path $layout 'aperture.exe') -Force
$manifest = Join-Path $layout 'AppxManifest.xml'
$template = Get-Content -LiteralPath (Join-Path $installer 'AppxManifest.xml.in') -Raw
[System.IO.File]::WriteAllText($manifest, $template.Replace('@VERSION@', "$version.0"))

$pri = Join-Path $layout 'resources.pri'
$config = Join-Path $installer 'priconfig.xml'
$makepri = Join-Path $sdk 'makepri.exe'
& $makepri new /pr $layout /cf $config /mn $manifest /of $pri /o
if ($LASTEXITCODE -ne 0) { throw "makepri.exe failed with exit code $LASTEXITCODE." }

if ($StageOnly) {
    Write-Host "MSIX layout staged at '$layout'."
    return
}

$package = Join-Path $dist "aperture-$version-x64.msix"
$makeappx = Join-Path $sdk 'makeappx.exe'
& $makeappx pack /d $layout /p $package /o
if ($LASTEXITCODE -ne 0) { throw "makeappx.exe failed with exit code $LASTEXITCODE." }
