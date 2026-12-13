# ShellZero Native Host Release Installer (Windows PowerShell)
# Downloads the SHA-256 verified shellzero-host-windows-amd64.exe binary from
# GitHub Releases and registers the Native Messaging Host manifest for Chrome,
# Microsoft Edge, Brave, and/or Firefox.
#
# Usage:
#   $id="<extension-id>"; irm https://keyrook.com/shellzero/install.ps1 | iex
#   $ff=1; irm https://keyrook.com/shellzero/install.ps1 | iex

param(
  [string]$ChromeId = $(if ($env:SHELLZERO_CHROME_ID) { $env:SHELLZERO_CHROME_ID } elseif ($id) { "$id" } else { "" }),
  [switch]$Firefox = $([bool]($env:SHELLZERO_FIREFOX -or $ff)),
  [string]$Version = $(if ($env:SHELLZERO_VERSION) { $env:SHELLZERO_VERSION } else { "0.1.0" })
)

$ErrorActionPreference = "Stop"
$HostName = "com.keyrook.shellzero.host"
$BaseUrl = if ($env:SHELLZERO_RELEASE_BASE) { $env:SHELLZERO_RELEASE_BASE } else { "https://github.com/keyrook/shellzero/releases/download/v$Version" }
$Asset = "shellzero-host-windows-amd64.exe"
$InstallDir = if ($env:SHELLZERO_INSTALL_DIR) { $env:SHELLZERO_INSTALL_DIR } else { Join-Path $env:LOCALAPPDATA "ShellZero" }
$BinPath = Join-Path $InstallDir "shellzero-host.exe"

$TmpDir = Join-Path ([System.IO.Path]::GetTempPath()) ("shellzero-install-" + [System.Guid]::NewGuid().ToString("N"))
New-Item -ItemType Directory -Force -Path $TmpDir | Out-Null

try {
  Write-Host "==> Downloading $Asset (v$Version)..."
  $TmpBin = Join-Path $TmpDir $Asset
  $TmpSums = Join-Path $TmpDir "SHA256SUMS"
  Invoke-WebRequest -UseBasicParsing -Uri "$BaseUrl/$Asset" -OutFile $TmpBin
  Invoke-WebRequest -UseBasicParsing -Uri "$BaseUrl/SHA256SUMS" -OutFile $TmpSums

  $Expected = ""
  foreach ($line in Get-Content $TmpSums) {
    if ($line -match '^\s*([0-9a-fA-F]{64})\s+\*?(.+?)\s*$') {
      if ($Matches[2] -eq $Asset) {
        $Expected = $Matches[1].ToLowerInvariant()
        break
      }
    }
  }
  if (-not $Expected) {
    throw "Checksum entry for $Asset not found in SHA256SUMS."
  }

  $Actual = (Get-FileHash -Algorithm SHA256 -Path $TmpBin).Hash.ToLowerInvariant()
  if ($Actual -ne $Expected) {
    throw "SHA-256 mismatch for $Asset (expected $Expected, got $Actual)."
  }
  Write-Host "==> Verified SHA-256 ($Actual)"

  New-Item -ItemType Directory -Force -Path $InstallDir | Out-Null
  Move-Item -Force -Path $TmpBin -Destination $BinPath
  Write-Host "==> Installed $BinPath"
} finally {
  Remove-Item -Recurse -Force -ErrorAction SilentlyContinue $TmpDir
}

if ($ChromeId) {
  $ManifestPath = Join-Path $InstallDir "$HostName.chromium.json"
  $Origins = New-Object System.Collections.Generic.List[string]
  $NewOrigin = "chrome-extension://$ChromeId/"
  $Origins.Add($NewOrigin)
  if (Test-Path $ManifestPath) {
    try {
      $Prev = Get-Content -Raw $ManifestPath | ConvertFrom-Json
      foreach ($o in $Prev.allowed_origins) {
        if ($o -and $o -ne $NewOrigin) { $Origins.Add([string]$o) }
      }
    } catch {}
  }

  @{
    name            = $HostName
    description     = "ShellZero Native Messaging Host (Local ConPTY & SSH2)"
    path            = $BinPath
    type            = "stdio"
    allowed_origins = @($Origins)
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
  $FfManifestPath = Join-Path $InstallDir "$HostName.firefox.json"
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
if (-not $ChromeId -and -not $Firefox) {
  Write-Host "Installed $BinPath. Run it with --ws 127.0.0.1:47321 or pass -ChromeId / -Firefox."
} else {
  Write-Host "Done! Switch back to your browser — ShellZero will connect automatically within 2 seconds."
}
