# Builds shellzero-host.exe and registers the Native Messaging Host manifest
# for Chrome, Edge, Brave, and/or Firefox on Windows (PowerShell).
#
# Usage:
#   & "$HOME\Documents\shellzero\scripts\install-host.ps1" -ChromeId "<32-char-extension-id>"
#   & "$HOME\Documents\shellzero\scripts\install-host.ps1" -Firefox

param(
  [string]$ChromeId = "",
  [switch]$Firefox
)

$ErrorActionPreference = "Stop"
$RootDir = Split-Path -Parent $PSScriptRoot
$HostName = "com.keyrook.shellzero.host"
$DistDir = Join-Path $RootDir "dist"
$BinPath = Join-Path $DistDir "shellzero-host.exe"

New-Item -ItemType Directory -Force -Path $DistDir | Out-Null

Write-Host "==> Building shellzero-host.exe..."
Push-Location (Join-Path $RootDir "core")
try {
  $env:CGO_ENABLED = "0"
  go build -ldflags="-s -w" -o $BinPath ./cmd/shellzero-host
} finally {
  Pop-Location
}

if (-not $ChromeId -and -not $Firefox) {
  Write-Host "Built $BinPath"
  Write-Host "Register with Chrome/Edge/Brave: $PSCommandPath -ChromeId <extension-id>"
  Write-Host "Register with Firefox:           $PSCommandPath -Firefox"
  exit 0
}

if ($ChromeId) {
  $ManifestPath = Join-Path $DistDir "$HostName.chromium.json"
  @{
    name            = $HostName
    description     = "ShellZero Native Messaging Host (Local ConPTY & SSH2)"
    path            = $BinPath
    type            = "stdio"
    allowed_origins = @("chrome-extension://$ChromeId/")
  } | ConvertTo-Json -Depth 4 | Set-Content -Encoding UTF8 $ManifestPath

  $RegPaths = @(
    "HKCU:\Software\Google\Chrome\NativeMessagingHosts\$HostName",
    "HKCU:\Software\Microsoft\Edge\NativeMessagingHosts\$HostName",
    "HKCU:\Software\BraveSoftware\Brave-Browser\NativeMessagingHosts\$HostName"
  )
  foreach ($rp in $RegPaths) {
    New-Item -Path $rp -Force | Out-Null
    Set-ItemProperty -Path $rp -Name "(default)" -Value $ManifestPath
    Write-Host "    Registered: $rp"
  }
}

if ($Firefox) {
  $FfManifestPath = Join-Path $DistDir "$HostName.firefox.json"
  @{
    name               = $HostName
    description        = "ShellZero Native Messaging Host (Local ConPTY & SSH2)"
    path               = $BinPath
    type               = "stdio"
    allowed_extensions = @("shellzero@keyrook.com")
  } | ConvertTo-Json -Depth 4 | Set-Content -Encoding UTF8 $FfManifestPath

  $FfReg = "HKCU:\Software\Mozilla\NativeMessagingHosts\$HostName"
  New-Item -Path $FfReg -Force | Out-Null
  Set-ItemProperty -Path $FfReg -Name "(default)" -Value $FfManifestPath
  Write-Host "    Registered: $FfReg"
}

Write-Host ""
Write-Host "Done! Switch back to your browser — ShellZero will connect automatically within 2 seconds."
