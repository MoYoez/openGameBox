$ErrorActionPreference = 'Stop'
$source, $build, $registration = $args
$arch = switch ([Runtime.InteropServices.RuntimeInformation]::OSArchitecture) {
    'X64' { 'amd64' }
    'Arm64' { 'arm64' }
    default { throw 'The runner requires x64 or ARM64.' }
}

$bin = Join-Path $HOME '.opengamebox\bin'
$runner = Join-Path $bin 'opengamebox-runner.exe'
$package = "opengamebox-runner-windows-$arch.zip"
$tmp = New-Item -ItemType Directory -Path (Join-Path ([IO.Path]::GetTempPath()) ([IO.Path]::GetRandomFileName()))
try {
    $url = switch ($source) {
        '--release' { "https://github.com/MoYoez/openGameBox/releases/download/$build/$package" }
        '--run' { "https://nightly.link/MoYoez/openGameBox/actions/runs/$build/runner-windows-$arch.zip" }
        default { throw 'Expected --release or --run.' }
    }
    $archive = Join-Path $tmp $url.Split('/')[-1]
    curl.exe -fsSL $url -o $archive
    if ($LASTEXITCODE -ne 0) { throw "Runner download failed: $url (curl exit $LASTEXITCODE). Registration has not started." }
    if ($source -eq '--run') {
        Expand-Archive -LiteralPath $archive -DestinationPath $tmp
    }
    Expand-Archive -LiteralPath (Join-Path $tmp $package) -DestinationPath $bin -Force
} finally {
    Remove-Item -LiteralPath $tmp -Recurse -Force
}

& $runner register @registration
if ($LASTEXITCODE -ne 0) { throw "Runner registration failed: exit $LASTEXITCODE" }
& $runner run
