# Launch the dedicated community-check Edge window on the secondary monitor
# so release checks never cover the user's primary screen.
[CmdletBinding()]
param([string]$PluginId = 'faketime')
$ErrorActionPreference = 'Stop'

$profile = Join-Path $env:LOCALAPPDATA 'faketime-community-check-profile'
$cache = Join-Path $profile 'secondary-display.json'
$x = -1420; $y = -924; $w = 1400; $h = 1900
if (Test-Path -LiteralPath $cache) {
    try {
        $d = Get-Content -LiteralPath $cache -Raw -Encoding UTF8 | ConvertFrom-Json
        $x = [int]$d.x + 20
        $y = [int]$d.y + 20
        $w = [Math]::Min([int]$d.width - 40, 1400)
        $h = [Math]::Min([int]$d.height - 40, 1900)
    } catch { }
}

$edge = 'C:\Program Files (x86)\Microsoft\Edge\Application\msedge.exe'
if (-not (Test-Path -LiteralPath $edge)) { $edge = 'C:\Program Files\Microsoft\Edge\Application\msedge.exe' }
if (-not (Test-Path -LiteralPath $edge)) { throw "Microsoft Edge not found" }
$url = "https://community.obsidian.md/account/plugins/$PluginId"
Start-Process -FilePath $edge -ArgumentList @(
    '--remote-debugging-port=9223',
    "--user-data-dir=$profile",
    "--window-position=$x,$y",
    "--window-size=$w,$h",
    $url
) | Out-Null
Write-Output "Community Edge on secondary monitor: $x,$y ${w}x${h} -> $url"
