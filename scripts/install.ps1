# End-user installer for shellzero-host.exe on Windows (PowerShell).
# Downloads the prebuilt binary from GitHub Releases, verifies SHA-256,
# installs into %LOCALAPPDATA%\ShellZero (no Go, no Administrator needed),
# and registers Native Messaging for Chrome, Edge, Brave, and/or Firefox.
#
# Usage:
#   $id="<32-char-extension-id>"; irm https://keyrook.com/shellzero/install.ps1 | iex
#   $ff=1; irm https://keyrook.com/shellzero/install.ps1 | iex

$ErrorActionPreference = "Stop"

$HostName = "com.keyrook.shellzero.host"
$ReleaseBase = if ($env:SHELLZERO_RELEASE_BASE) { $env:SHELLZERO_RELEASE_BASE } else { "https://github.com/keyrook/shellzero/releases/latest/download" }
$Artifact = "shellzero-host-windows-amd64.exe"
$InstallDir = Join-Path $env:LOCALAPPDATA "ShellZero"
$BinPath = Join-Path $InstallDir "shellzero-host.exe"

$ChromeId = if ($id) { "$id" } else { "" }
$InstallFirefox = [bool]$ff

New-Item -ItemType Directory -Force -Path $InstallDir | Out-Null
$TmpBin = Join-Path $InstallDir "$Artifact.tmp"
$TmpSums = Join-Path $InstallDir "SHA256SUMS.tmp"

try {
  Write-Host "==> Downloading $Artifact and SHA256SUMS..."
  Invoke-WebRequest -UseBasicParsing -Uri "$ReleaseBase/$Artifact" -OutFile $TmpBin
  Invoke-WebRequest -UseBasicParsing -Uri "$ReleaseBase/SHA256SUMS" -OutFile $TmpSums

  $ExpectedLine = Get-Content $TmpSums | Where-Object { $_ -match "\s+$Artifact$" } | Select-Object -First 1
  if (-not $ExpectedLine) {
    throw "Artifact $Artifact not found in SHA256SUMS"
  }
  $ExpectedHash = ($ExpectedLine -split "\s+")[0].ToLowerInvariant()
  $ActualHash = (Get-FileHash -Algorithm SHA256 -Path $TmpBin).Hash.ToLowerInvariant()
  if ($ActualHash -ne $ExpectedHash) {
    throw "SHA-256 mismatch for $Artifact (expected $ExpectedHash, got $ActualHash)"
  }

  Move-Item -Force $TmpBin $BinPath
  Write-Host "==> Installed $BinPath (SHA-256 verified)"
} finally {
  Remove-Item -Force -ErrorAction SilentlyContinue $TmpBin, $TmpSums
}

if ($ChromeId) {
  $ManifestPath = Join-Path $InstallDir "$HostName.chromium.json"
  @{
    name            = $HostName
    description     = "ShellZero Native Messaging Host (Local ConPTY & SSH2)"
    path            = $BinPath
    type            = "stdio"
    allowed_origins = @("chrome-extension://$ChromeId/")
  } | ConvertTo-Json -Depth 4 | Set-Content -Encoding UTF8 $ManifestPath

  foreach ($rp in @(
    "HKCU:\Software\Google\Chrome\NativeMessagingHosts\$HostName",
    "HKCU:\Software\Microsoft\Edge\NativeMessagingHosts\$HostName",
    "HKCU:\Software\BraveSoftware\Brave-Browser\NativeMessagingHosts\$HostName"
  )) {
    New-Item -Path $rp -Force | Out-Null
    Set-ItemProperty -Path $rp -Name "(default)" -Value $ManifestPath
    Write-Host "    Registered: $rp"
  }
}

if ($InstallFirefox) {
  $FfManifest = Join-Path $InstallDir "$HostName.firefox.json"
  @{
    name               = $HostName
    description        = "ShellZero Native Messaging Host (Local ConPTY & SSH2)"
    path               = $BinPath
    type               = "stdio"
    allowed_extensions = @("shellzero@keyrook.com")
  } | ConvertTo-Json -Depth 4 | Set-Content -Encoding UTF8 $FfManifest

  $FfReg = "HKCU:\Software\Mozilla\NativeMessagingHosts\$HostName"
  New-Item -Path $FfReg -Force | Out-Null
  Set-ItemProperty -Path $FfReg -Name "(default)" -Value $FfManifest
  Write-Host "    Registered: $FfReg"
}

Write-Host ""
Write-Host "Done! Switch back to your browser — ShellZero will connect automatically."
