<#
.SYNOPSIS
  Makes Hydra start automatically at logon, so it is always there when agents spawn.

.DESCRIPTION
  Drops a shortcut to hydra-autostart.vbs into the current user's Startup folder.
  Chosen over a Scheduled Task because it needs no elevation and is trivially
  reversible — the user can see and delete the entry themselves.

  Run with -Uninstall to remove it.
#>
[CmdletBinding()]
param([switch]$Uninstall)

$ErrorActionPreference = 'Stop'

$scriptDir = Split-Path -Parent $MyInvocation.MyCommand.Path
$vbs       = Join-Path $scriptDir 'hydra-autostart.vbs'
$startup   = [Environment]::GetFolderPath('Startup')
$linkPath  = Join-Path $startup 'Hydra.lnk'

if ($Uninstall) {
  if (Test-Path $linkPath) {
    Remove-Item $linkPath -Force
    Write-Host "Removed: $linkPath"
    Write-Host "Hydra will no longer start at logon. Any running instance keeps running."
  } else {
    Write-Host "Nothing to remove - no autostart entry at $linkPath"
  }
  return
}

if (-not (Test-Path $vbs)) { throw "Missing launcher: $vbs" }

$shell = New-Object -ComObject WScript.Shell
$link = $shell.CreateShortcut($linkPath)
$link.TargetPath       = "$env:SystemRoot\System32\wscript.exe"
$link.Arguments        = """$vbs"""
$link.WorkingDirectory = Split-Path -Parent $scriptDir
$link.Description      = 'Hydra - agent command center'
$link.Save()

Write-Host "Installed: $linkPath"
Write-Host "Hydra will start hidden at every logon and serve http://127.0.0.1:5274"
Write-Host ""
Write-Host "Start it now without logging out:"
Write-Host "  wscript `"$vbs`""
Write-Host ""
Write-Host "Remove later:"
Write-Host "  powershell -File `"$($MyInvocation.MyCommand.Path)`" -Uninstall"
