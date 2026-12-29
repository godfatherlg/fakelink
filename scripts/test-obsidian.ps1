# Launch Obsidian for UI tests with the persistent, pre-trusted profile.
#
# The profile is shared with the fakecard test setup and must never be deleted:
# creating a fresh profile causes the "trust the vault author" prompt every run.
[CmdletBinding()]
param(
    [string]$VaultPath = 'F:\OBtest\test',
    [int]$Port = 9222,
    [string]$ProfileRoot = (Join-Path $env:LOCALAPPDATA 'fakecard-test-profile'),
    [switch]$SkipDeploy
)
$ErrorActionPreference = 'Stop'
$repo = Split-Path -Parent $PSScriptRoot
$userData = Join-Path $ProfileRoot 'UserData'
$roaming = Join-Path $ProfileRoot 'Roaming'
$pluginDir = Join-Path $VaultPath '.obsidian\plugins\fakelink'

if (-not (Test-Path (Join-Path $userData 'obsidian.json'))) {
    throw "Test profile not initialized: $userData"
}
if (-not (Test-Path $pluginDir)) {
    throw "fakelink plugin directory not found: $pluginDir"
}
if (-not $SkipDeploy) {
    foreach ($file in @('main.js', 'manifest.json', 'styles.css')) {
        $source = Join-Path $repo $file
        if (-not (Test-Path $source)) { throw "Build output missing: $source. Run npm run build first." }
        Copy-Item $source (Join-Path $pluginDir $file) -Force
    }
    $community = Join-Path $VaultPath '.obsidian\community-plugins.json'
    if (Test-Path $community) {
        $list = New-Object System.Collections.ArrayList
        foreach ($item in (Get-Content $community -Raw -Encoding UTF8 | ConvertFrom-Json)) {
            [void]$list.Add([string]$item)
        }
        # Test the companion plugins together so cross-plugin conflicts show up.
        $companions = @('fakecard', 'fakelink', 'faketime')
        $changed = $false
        foreach ($id in $companions) {
            if (-not (Test-Path (Join-Path $VaultPath ".obsidian\plugins\$id"))) { continue }
            if (-not $list.Contains($id)) {
                [void]$list.Add($id)
                $changed = $true
            }
        }
        if ($changed) {
            $json = ConvertTo-Json -InputObject @($list)
            [System.IO.File]::WriteAllText($community, $json, (New-Object System.Text.UTF8Encoding($false)))
        }
    }
}

$configPath = Join-Path $userData 'obsidian.json'
if (Test-Path $configPath) {
    $config = Get-Content $configPath -Raw -Encoding UTF8 | ConvertFrom-Json
    $wanted = [System.IO.Path]::GetFullPath($VaultPath).TrimEnd('\')
    foreach ($property in $config.vaults.PSObject.Properties) {
        $entry = $property.Value
        $entryPath = [System.IO.Path]::GetFullPath([string]$entry.path).TrimEnd('\')
        $isWanted = $entryPath -ieq $wanted
        $entry | Add-Member -NotePropertyName open -NotePropertyValue $isWanted -Force
    }
    # Write UTF-8 WITHOUT BOM: PowerShell 5.1's -Encoding UTF8 adds a BOM that
    # makes Obsidian treat the vault registry as invalid, re-register the vault
    # with a new random id, and show the "信任仓库作者" prompt every launch.
    $json = $config | ConvertTo-Json -Depth 8
    [System.IO.File]::WriteAllText($configPath, $json, (New-Object System.Text.UTF8Encoding($false)))
}

$helper = Join-Path $repo 'scripts\test-obsidian-open.mjs'
try {
    $existing = Invoke-RestMethod "http://127.0.0.1:$Port/json/list" -TimeoutSec 1
    if ($existing) {
        Write-Output "Obsidian CDP already available: http://127.0.0.1:$Port"
        if (Test-Path $helper) {
            & node $helper $Port $VaultPath
            if ($LASTEXITCODE -ne 0) { throw "The test vault did not open or fakelink did not load (node exit $LASTEXITCODE)." }
        }
        return
    }
} catch { }

# Launch with windowsHide so the first frame never paints on the primary
# monitor, move every window to the secondary monitor, then show them.
$launcher = Join-Path $repo 'scripts\launch-test-obsidian.mjs'
if (-not (Test-Path $launcher)) { throw "Launcher missing: $launcher" }
& node $launcher $Port $VaultPath
if ($LASTEXITCODE -ne 0) { throw "The test vault did not open or fakelink did not load (node exit $LASTEXITCODE)." }
Write-Output "CDP: http://127.0.0.1:$Port"
Write-Output "Vault: $VaultPath"
Write-Output "Profile: $ProfileRoot"
