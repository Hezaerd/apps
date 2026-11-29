$ErrorActionPreference = 'Stop'
$source = 'https://www.modelscope.cn/models/RapidAI/RapidOCR/resolve/v3.10.0/onnx/PP-OCRv6'
$irVersionFieldTag = 8
$upstreamIrVersion = 10
$irVersionByteOffset = 1
$windowsMlIrVersion = 9
$models = @(
    @{
        Path = 'det/PP-OCRv6_det_small.onnx'
        Upstream = '090f04abcd9d9a7498bc4ebf677e4cb9bdce1fe4197ddb7e529f1ef44e1ff94f'
        Patched = 'ecc28f01ff810bb32c3d3b516febfb69e5449e98418b3a1fda52ec1b64e544fc'
    },
    @{
        Path = 'rec/PP-OCRv6_rec_medium.onnx'
        Upstream = 'eef444829dbbe18d7fea59a3f6eb75647518d2b3a9568d27c92e42940204894b'
        Patched = 'ae1a9bb36342c6bdb0f134fbb04e4ee8e8f540cd6954cc3591b599e4b21ec981'
    }
)

$directory = [IO.Path]::GetFullPath((Join-Path $PSScriptRoot '../models'))
[IO.Directory]::CreateDirectory($directory) | Out-Null
foreach ($model in $models) {
    $name = Split-Path -Leaf $model.Path
    $path = Join-Path $directory $name
    if ((Test-Path -LiteralPath $path -PathType Leaf) -and
        (Get-FileHash -LiteralPath $path).Hash -eq $model.Patched) {
        continue
    }

    $temp = "$path.$([Guid]::NewGuid()).tmp"
    try {
        Invoke-WebRequest -UseBasicParsing -Uri "$source/$($model.Path)" -OutFile $temp
        if ((Get-FileHash -LiteralPath $temp).Hash -ne $model.Upstream) {
            throw "Unexpected upstream SHA-256 for $name."
        }
        $stream = [IO.File]::Open($temp, [IO.FileMode]::Open, [IO.FileAccess]::ReadWrite)
        try {
            if ($stream.ReadByte() -ne $irVersionFieldTag -or $stream.ReadByte() -ne $upstreamIrVersion) {
                throw "Unexpected ONNX IR header for $name."
            }
            $stream.Position = $irVersionByteOffset
            $stream.WriteByte($windowsMlIrVersion)
        } finally {
            $stream.Dispose()
        }
        if ((Get-FileHash -LiteralPath $temp).Hash -ne $model.Patched) {
            throw "Unexpected patched SHA-256 for $name."
        }
        Move-Item -LiteralPath $temp -Destination $path -Force
    } finally {
        if (Test-Path -LiteralPath $temp) {
            Remove-Item -LiteralPath $temp
        }
    }
}
