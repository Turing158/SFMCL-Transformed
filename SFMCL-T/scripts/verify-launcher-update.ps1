#requires -Version 7
param([string]$Fixture, [string]$Evidence)
$ErrorActionPreference = 'Stop'
$Fixture = (Resolve-Path -LiteralPath $Fixture).Path
$Evidence = [IO.Path]::GetFullPath($Evidence)
$scratch = Join-Path $Evidence 'scratch'
[void][IO.Directory]::CreateDirectory($scratch)
$makensis = Join-Path $env:LOCALAPPDATA 'tauri/NSIS/makensis.exe'
$records = @()

try {
    foreach ($edition in @('single', 'single-versioned', 'single-version-collision', 'installer', 'installer-failure', 'installer-partial-failure')) {
        $root = Join-Path $scratch $edition
        $destination = Join-Path $root '中文路径 & spaces'
        $run = Join-Path $root 'handoff'
        [void][IO.Directory]::CreateDirectory($destination)
        [void][IO.Directory]::CreateDirectory($run)
        $single = $edition -like 'single*'
        $versioned = $edition -like 'single-version*'
        $collision = $edition -eq 'single-version-collision'
        $expectsFailure = $collision -or $edition -like '*failure'
        $name = switch ($edition) {
            'single' { '我的 自定义启动器 & 旧名.exe' }
            { $versioned } { '我的 自定义启动器 & v1.2.3_自用-x64.exe' }
            default { 'SFMCL-T.exe' }
        }
        $target = Join-Path $destination $name
        if ($edition -eq 'single-versioned') {
            [IO.File]::WriteAllText([IO.Path]::ChangeExtension($target, 'sfmcl-update.lock'), '')
        }
        $updatedPath = $target
        if ($versioned) {
            $updatedPath = Join-Path $destination '我的 自定义启动器 & v9.9.9_自用-x64.exe'
        }
        $restart = if ($expectsFailure) { $target } else { $updatedPath }
        if ($collision) { [IO.File]::WriteAllText($updatedPath, 'Existing file') }
        Copy-Item -LiteralPath $Fixture -Destination $target
        # A different but executable old fixture proves the shorter payload replaces every byte.
        $stream = [IO.File]::Open($target, [IO.FileMode]::Append)
        $stream.Write([Text.Encoding]::UTF8.GetBytes('old version trailer'))
        $stream.Dispose()
        $originalHash = (Get-FileHash -LiteralPath $target -Algorithm SHA256).Hash.ToLowerInvariant()
        $payload = Join-Path $run 'payload.exe'
        if ($single) {
            Copy-Item -LiteralPath $Fixture -Destination $payload
        } else {
            $nsi = Join-Path $root 'fixture.nsi'
            # This isolated NSIS package writes only into the explicit /D test destination.
            $source = @'
Unicode true
Name "SFMCL Update Fixture"
OutFile "@PAYLOAD@"
RequestExecutionLevel user
InstallDir "@DESTINATION@"
Section
  SetOutPath "$INSTDIR"
  FileOpen $0 "$INSTDIR\installer-args.txt" w
  FileWriteUTF16LE $0 "$CMDLINE"
  FileClose $0
  FileOpen $0 "$INSTDIR\installer-directory.txt" w
  FileWriteUTF16LE $0 "$INSTDIR"
  FileClose $0
  IfSilent +2 0
  Abort "Expected silent installation"
@INSTALL@
SectionEnd
'@
            $install = if ($edition -eq 'installer-failure') { '  SetErrorLevel 7' } elseif ($edition -eq 'installer-partial-failure') { '  Delete "$INSTDIR\SFMCL-T.exe"' + "`n" + '  SetErrorLevel 7' } else { '  File /oname=SFMCL-T.exe "' + $Fixture + '"' }
            $source = $source.Replace('@PAYLOAD@', $payload).Replace('@DESTINATION@', (Join-Path $root 'unused-default')).Replace('@INSTALL@', $install)
            [IO.File]::WriteAllText($nsi, $source)
            & $makensis /V2 $nsi *> (Join-Path $root 'nsis-build.log')
            if ($LASTEXITCODE -ne 0) { throw 'Fixture NSIS build failed' }
        }
        $plan = @{
            target = $target; parent_pid = 0; single = $single; version = '9.9.9'
            size = (Get-Item -LiteralPath $payload).Length
            digest = (Get-FileHash -LiteralPath $payload -Algorithm SHA256).Hash.ToLowerInvariant()
            original_digest = $originalHash
            job = @{ id = $edition; title = '更新启动器 v9.9.9'; status = 'running'; currentStep = 3; createdAt = 0; downloadId = $null; error = $null; log = @(); nonCancellable = $true; steps = @('获取更新','下载更新','校验文件','安装启动器') | ForEach-Object { @{ name = $_; status = 'running'; detail = '' } } }
        }
        $plan | ConvertTo-Json -Depth 8 | Set-Content -LiteralPath (Join-Path $run 'plan.json') -Encoding utf8NoBOM
        $parent = Start-Process -FilePath $target -ArgumentList @('--fixture-update', ('"' + $run + '"')) -WindowStyle Hidden -PassThru
        if (-not $parent.WaitForExit(30000) -or $parent.ExitCode -ne 0) { throw 'Parent fixture failed' }
        $deadline = [DateTime]::UtcNow.AddSeconds(30)
        $marker = [IO.Path]::ChangeExtension($restart, 'restarted')
        while (-not (Test-Path -LiteralPath $marker)) {
            if ([DateTime]::UtcNow -gt $deadline) { throw "Helper did not restart $edition" }
            Start-Sleep -Milliseconds 100
        }
        if (-not (Test-Path -LiteralPath (Join-Path $run 'parent-checked'))) { throw 'Original changed before parent exited' }
        if ([IO.File]::ReadAllText($marker) -cne $restart) { throw 'Unexpected restart path' }
        if (@(Get-ChildItem -LiteralPath $destination -File -Force -Filter '*.sfmcl-update.lock').Count -ne 0) {
            throw "Update left a lock file after restarting $edition"
        }
        $outcome = Get-Content -LiteralPath (Join-Path $run 'result.json') -Raw | ConvertFrom-Json
        $actual = (Get-FileHash -LiteralPath $restart -Algorithm SHA256).Hash.ToLowerInvariant()
        if ($expectsFailure) {
            if (-not $outcome.error -or $actual -ne $originalHash) { throw 'Failed update did not preserve original and record failure' }
        } else {
            if ($outcome.error -or $actual -ne (Get-FileHash -LiteralPath $Fixture -Algorithm SHA256).Hash.ToLowerInvariant()) { throw 'Updated executable is incomplete' }
        }
        if ($versioned -and -not $collision -and (Test-Path -LiteralPath $target)) { throw 'Old versioned filename remains' }
        if ($collision -and ([IO.File]::ReadAllText($updatedPath) -ne 'Existing file' -or $outcome.error -notlike '*更新目标文件已存在*')) { throw 'Filename conflict was not protected or reported' }
        if (-not $single) {
            $installerArgs = Get-Content -LiteralPath (Join-Path $destination 'installer-args.txt') -Raw -Encoding unicode
            $installerDirectory = Get-Content -LiteralPath (Join-Path $destination 'installer-directory.txt') -Raw -Encoding unicode
            [IO.File]::WriteAllText((Join-Path $Evidence "$edition-args.txt"), $installerArgs + "`nDirectory: " + $installerDirectory)
            # NSIS consumes and removes /D from $CMDLINE before the script executes.
            if (-not $installerArgs.Contains('/S /UPDATE /NS') -or $installerDirectory -ne $destination) { throw 'Silent installer directory arguments changed' }
        }
        $records += @{ edition = $edition; target = $target; restart = $restart; passed = $true; error = $outcome.error; sha256 = $actual }
    }
    $records | ConvertTo-Json -Depth 5 | Set-Content (Join-Path $Evidence 'helper-integration.json')
    Write-Host 'Passed: parent-exit handoff, original and versioned EXE names, filename collision, lock-file cleanup, silent NSIS directory/arguments, installer failure recovery, restart.'
} finally {
    # Only remove recorded fixtures, after confirming all helpers/fixture processes have exited.
    $prefix = [IO.Path]::GetFullPath($scratch).TrimEnd('\') + '\'
    $running = @(Get-CimInstance Win32_Process | Where-Object { $_.ExecutablePath -and $_.ExecutablePath.StartsWith($prefix, [StringComparison]::OrdinalIgnoreCase) })
    if ($running.Count -eq 0 -and $prefix.StartsWith($Evidence.TrimEnd('\') + '\', [StringComparison]::OrdinalIgnoreCase)) {
        $links = @(Get-ChildItem -LiteralPath $scratch -Recurse -Force | Where-Object { $_.Attributes -band [IO.FileAttributes]::ReparsePoint })
        if ($links.Count -ne 0) { throw 'Refusing cleanup through a link' }
        Remove-Item -LiteralPath $scratch -Recurse -Force
    } else { Write-Warning "Fixture still running; retained $scratch" }
}
