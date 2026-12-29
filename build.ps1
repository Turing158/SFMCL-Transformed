#requires -Version 5.1
<#
.SYNOPSIS
Build Windows packages or dispatch to the native Linux/macOS packaging entry.
.EXAMPLE
.\build.ps1 installer
.EXAMPLE
.\build.ps1 single -NoExeCompression
.EXAMPLE
.\build.ps1 -Architecture x86
#>
[CmdletBinding()]
param(
    [Parameter(Position = 0)]
    [ValidateSet('installer', 'single', 'all', 'deb', 'dmg')]
    [string]$Mode = 'all',
    [ValidateSet('x64', 'x86', 'all', 'arm64')]
    [string]$Architecture = 'all',
    [switch]$NoExeCompression,
    [switch]$InstallDependencies,
    [switch]$Check
)
$ErrorActionPreference = 'Stop'
if ([Environment]::OSVersion.Platform -ne [PlatformID]::Win32NT) {
    if ($NoExeCompression) { throw '-NoExeCompression applies only to Windows single-file builds.' }
    $nativeArguments = @()
    if ($Mode -ne 'all') { $nativeArguments += $Mode.ToLowerInvariant() }
    if ($Architecture -ne 'all') { $nativeArguments += @('--arch', $Architecture.ToLowerInvariant()) }
    if ($Check) { $nativeArguments += '--check' }
    & node (Join-Path $PSScriptRoot 'build.mjs') @nativeArguments
    exit $LASTEXITCODE
}
if ($Mode -notin @('all', 'installer', 'single') -or $Architecture -eq 'arm64') {
    throw 'Windows supports installer, single or all for x64 and x86.'
}
$projectRoot = Join-Path $PSScriptRoot 'SFMCL-T'
. (Join-Path $projectRoot 'scripts\windows-common.ps1')
. (Join-Path $projectRoot 'scripts\compression.ps1')
$scratch = $null
$previousOutputEncoding = [Console]::OutputEncoding
$previousCxxFlags = @{}
$buildChannels = @{
    SFMCL_T_LITTLESKIN_CLIENT_ID = 'littleskin'
    SFMCL_T_PLAYTOGETHER_CONFIG = 'playtogether'
    SFMCL_T_BUNDLED_CURSEFORGE_API_KEY = 'curseforge'
}
$previousChannels = @{}
$packageChannels = @{}
Push-Location -LiteralPath $PSScriptRoot
try {
    # Cargo and Node emit UTF-8, including paths containing Chinese characters.
    [Console]::OutputEncoding = [Text.UTF8Encoding]::new($false)
    $modes = if ($Mode -eq 'all') { @('single', 'installer') } else { @($Mode) }
    $architectures = if ($Architecture -eq 'all') { @('x64', 'x86') } else { @($Architecture) }
    $targetByArchitecture = @{ x64 = 'x86_64-pc-windows-msvc'; x86 = 'i686-pc-windows-msvc' }
    $targets = @($architectures | ForEach-Object { $targetByArchitecture[$_] })
    if ($NoExeCompression -and 'single' -notin $modes) {
        throw '-NoExeCompression applies only to single/all.'
    }
    Assert-DevelopmentTools -Targets $targets
    foreach ($variable in $buildChannels.Keys) {
        $previousChannels[$variable] = [Environment]::GetEnvironmentVariable($variable, 'Process')
        $packageChannels[$variable] = Get-BuildChannel -Channel $buildChannels[$variable] -Override $previousChannels[$variable]
        [Environment]::SetEnvironmentVariable($variable, $packageChannels[$variable], 'Process')
    }
    Invoke-Checked -File 'node.exe' -Arguments @((Join-Path $projectRoot 'scripts\build-channels.mjs'))
    if ($Check) {
        Write-Host "Build prerequisites OK. Modes: $($modes -join ', '); architectures: $($architectures -join ', ')"
        exit 0
    }
    # Dependency installation does not need access to the release channels.
    foreach ($variable in $buildChannels.Keys) {
        [Environment]::SetEnvironmentVariable($variable, $null, 'Process')
    }
    Set-Location -LiteralPath $projectRoot
    Sync-NodeDependencies -ProjectRoot $projectRoot -Force:$InstallDependencies
    Repair-StaleCargoCache -WorkspaceRoot $projectRoot
    $config = Get-Content -LiteralPath 'src-tauri\tauri.conf.json' -Raw | ConvertFrom-Json
    $metadataJson = & cargo.exe metadata --format-version 1 --no-deps --locked
    if ($LASTEXITCODE -ne 0) { throw 'Cannot read Cargo workspace metadata.' }
    $metadata = $metadataJson | ConvertFrom-Json
    $output = Join-Path $PSScriptRoot 'release'
    $toolCache = Join-Path $PSScriptRoot '.runtime\packaging\tools'
    $scratch = Join-Path $PSScriptRoot ('.runtime\packaging\runs\' + [guid]::NewGuid().ToString('N'))
    [void][IO.Directory]::CreateDirectory($output)
    [void][IO.Directory]::CreateDirectory($scratch)
    $cli = 'node_modules/@tauri-apps/cli/tauri.js'
    $artifacts = @()
    foreach ($architectureName in $architectures) {
        $target = $targetByArchitecture[$architectureName]
        $binaryDirectory = Join-Path $metadata.target_directory "$target\release"
        $binary = Join-Path $binaryDirectory "$($config.mainBinaryName).exe"
        $name = "$($config.productName)_v$($config.version)_$architectureName"
        # Tauri's static VC runtime setting does not reach cc-based C++ dependencies.
        # UnRAR must also use /MT so a single-file release does not need MSVCP140.dll.
        $cxxVariable = 'CXXFLAGS_' + $target.Replace('-', '_')
        $previousCxxFlags[$cxxVariable] = [Environment]::GetEnvironmentVariable($cxxVariable, 'Process')
        [Environment]::SetEnvironmentVariable($cxxVariable, ($previousCxxFlags[$cxxVariable] + ' /MT').Trim(), 'Process')
        foreach ($packageMode in $modes) {
            # Only the single-file build defaults games to the executable's folder.
            $buildArguments = @($cli, 'build', '--no-bundle', '--ci', '--target', $target)
            if ($packageMode -eq 'single') { $buildArguments += @('--features', 'single-file') }
            $buildArguments += @('--', '--locked')
            Write-Host "Building Windows $architectureName $packageMode ($target)..."
            foreach ($variable in $packageChannels.Keys) {
                [Environment]::SetEnvironmentVariable($variable, $packageChannels[$variable], 'Process')
            }
            Invoke-Checked -File 'node.exe' -Arguments $buildArguments
            foreach ($variable in $packageChannels.Keys) {
                [Environment]::SetEnvironmentVariable($variable, $null, 'Process')
            }
            if (-not (Test-Path -LiteralPath $binary)) { throw "Missing build output: $binary" }
            Assert-StandaloneExecutable -Path $binary -Architecture $architectureName

            if ($packageMode -eq 'single') {
                $destination = Join-Path $output "${name}.exe"
                $single = Join-Path $scratch "${name}.exe"
                if ($NoExeCompression) {
                    Copy-Item -LiteralPath $binary -Destination $single
                } else {
                    Compress-SingleExecutable -Source $binary -Destination $single -CacheRoot $toolCache
                }
                if ((Get-ExecutableArchitecture -Path $single) -ne $architectureName) {
                    throw "Single executable has the wrong architecture: $single"
                }
                Move-Item -LiteralPath $single -Destination $destination -Force
                $artifacts += $destination
                Write-Host "Single executable: $destination"
            }

            if ($packageMode -eq 'installer') {
                Invoke-Checked -File 'node.exe' -Arguments @($cli, 'bundle', '--bundles', 'nsis', '--ci', '--target', $target)
                # Tauri's internal bundle filename uses the raw version; release filenames add v.
                $setup = Join-Path $binaryDirectory "bundle\nsis\$($config.productName)_$($config.version)_$architectureName-setup.exe"
                if (-not (Test-Path -LiteralPath $setup)) { throw "NSIS did not produce the expected installer: $setup" }
                $destination = Join-Path $output "${name}_installer.exe"
                Copy-Item -LiteralPath $setup -Destination $destination -Force
                $artifacts += $destination
            }
        }
    }

    foreach ($artifact in $artifacts) {
        $file = Get-Item -LiteralPath $artifact
        Write-Host ("{0} ({1:N1} MiB)" -f $file.FullName, ($file.Length / 1MB))
        Write-Host ("  SHA256: " + (Get-FileHash -LiteralPath $artifact -Algorithm SHA256).Hash)
    }
} catch {
    [Console]::Error.WriteLine($_.Exception.Message)
    exit 1
} finally {
    foreach ($variable in $previousChannels.Keys) {
        [Environment]::SetEnvironmentVariable($variable, $previousChannels[$variable], 'Process')
    }
    [Console]::OutputEncoding = $previousOutputEncoding
    foreach ($cxxVariable in $previousCxxFlags.Keys) {
        [Environment]::SetEnvironmentVariable($cxxVariable, $previousCxxFlags[$cxxVariable], 'Process')
    }
    if ($scratch) {
        Remove-PackagingScratch -Path $scratch -Root (Join-Path $PSScriptRoot '.runtime\packaging\runs')
    }
    Pop-Location
}
