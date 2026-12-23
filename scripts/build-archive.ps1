# Build a local release candidate without publishing or touching old archives.
[CmdletBinding()]
param(
    [switch]$Installer,
    [string]$SignCommand = '',
    [string]$MakensisPath = ''
)
$ErrorActionPreference = 'Stop'
$repo = Split-Path -Parent $PSScriptRoot
if ($Installer -and $MakensisPath) { $MakensisPath = (Resolve-Path -LiteralPath $MakensisPath).Path }

function Invoke-CompressArchiveWithRetry {
    param(
        [Parameter(Mandatory)][string[]]$LiteralPath,
        [Parameter(Mandatory)][string]$DestinationPath,
        [int]$MaxAttempts = 6,
        [int]$DelayMs = 350
    )
    for ($attempt = 1; $attempt -le $MaxAttempts; $attempt++) {
        try {
            if (Test-Path -LiteralPath $DestinationPath) {
                Remove-Item -LiteralPath $DestinationPath -Force -ErrorAction SilentlyContinue
            }
            Compress-Archive -LiteralPath $LiteralPath -DestinationPath $DestinationPath -CompressionLevel Optimal
            return
        } catch {
            if ($attempt -ge $MaxAttempts) { throw }
            # Windows Defender / AV scanners often hold a brief read lock right
            # after copying or smoke-testing a newly compiled .exe.
            Start-Sleep -Milliseconds ($DelayMs * $attempt)
        }
    }
}

Push-Location $repo
try {
    & (Join-Path $PSScriptRoot 'sync-skill.ps1') -Check
    $source = Get-Content backend/version/version.go -Raw
    if ($source -notmatch 'const\s+Version\s*=\s*"([^"]+)"') { throw 'Version missing' }
    $version = $Matches[1]
    $arch = & go env GOARCH
    if ($LASTEXITCODE -ne 0 -or -not $arch) { throw 'Cannot determine the Go target architecture' }
    if ($Installer) {
        if ($arch -notin 'amd64', 'arm64') { throw "Unsupported installer architecture: $arch" }
        if (-not $MakensisPath) {
            $MakensisPath = (Get-Command makensis.exe -CommandType Application -ErrorAction SilentlyContinue).Source
            if (-not $MakensisPath) {
                $MakensisPath = Join-Path ([Environment]::GetFolderPath('ProgramFilesX86')) 'NSIS/makensis.exe'
            }
        }
        if (-not (Test-Path -LiteralPath $MakensisPath -PathType Leaf)) { throw 'Install NSIS or specify -MakensisPath' }
        $bootstrapDir = Join-Path $repo 'build/windows/installer/tmp'
        & wails3 generate webview2bootstrapper -dir $bootstrapDir
        $bootstrap = Join-Path $bootstrapDir 'MicrosoftEdgeWebview2Setup.exe'
        if ($LASTEXITCODE -ne 0 -or (Get-Item -LiteralPath $bootstrap).Length -eq 0) {
            throw 'WebView2 bootstrapper generation failed'
        }
    }
    & (Join-Path $PSScriptRoot 'build.ps1')
    $commit = (& git rev-parse HEAD).Trim()
    if ($LASTEXITCODE -ne 0) { throw 'Cannot identify commit' }
    $state = @(& git status --porcelain)
    if ($LASTEXITCODE -ne 0) { throw 'Cannot inspect working tree' }
    $suffix = if ($state.Count) { '-dirty' } else { '' }
    $leaf = "$(Get-Date -Format 'yyyyMMdd-HHmmss-fff')-$($commit.Substring(0,7))$suffix"
    $archive = Join-Path (Split-Path -Parent $repo) "_build_artifacts/gxShell/$leaf"
    if (Test-Path -LiteralPath $archive) { throw 'Archive already exists' }
    $null = New-Item -ItemType Directory -Path $archive
    $null = New-Item -ItemType Directory -Path (Join-Path $archive 'CLI')
    $files = [ordered]@{
        'build/bin/gxShell.exe' = 'gxShell.exe'
        'gxshell-cli.exe' = 'CLI/gxshell-cli.exe'
        'LICENSE' = 'LICENSE'
        'docs/cli.md' = 'CLI/CLI-README.md'
        'docs/cli.zh-CN.md' = 'CLI/CLI-README.zh-CN.md'
        'docs/agent-guide.md' = 'CLI/agent-guide.md'
        'docs/mcp.md' = 'CLI/mcp.md'
        'docs/mcp.zh-CN.md' = 'CLI/mcp.zh-CN.md'
        'skills/README.md' = 'skills/README.md'
        'skills/gxshell/SKILL.md' = 'skills/gxshell/SKILL.md'
        'skills/gxshell/references/agent-guide.md' = 'skills/gxshell/references/agent-guide.md'
        'skills/gxshell/references/cli.md' = 'skills/gxshell/references/cli.md'
        'scripts/install-skill.ps1' = 'scripts/install-skill.ps1'
    }
    foreach ($item in $files.GetEnumerator()) {
        $destination = Join-Path $archive $item.Value
        $null = New-Item -ItemType Directory -Path (Split-Path -Parent $destination) -Force
        Copy-Item -LiteralPath $item.Key -Destination $destination
        if ((Get-FileHash -LiteralPath $item.Key).Hash -ne (Get-FileHash -LiteralPath $destination).Hash) {
            throw "Copy checksum mismatch: $($item.Value)"
        }
    }
    if ($SignCommand) {
        foreach ($bin in @('gxShell.exe', 'CLI/gxshell-cli.exe')) {
            $binPath = Join-Path $archive $bin
            & $SignCommand $binPath
            if ($LASTEXITCODE -ne 0) { throw "Signing failed for $bin" }
        }
    }
    $reported = & (Join-Path $archive 'CLI/gxshell-cli.exe') version
    if ($LASTEXITCODE -ne 0 -or $reported -ne "gxshell-cli version $version") { throw 'Archived CLI smoke test failed' }
    $sigStatus = (Get-AuthenticodeSignature -FilePath (Join-Path $archive 'gxShell.exe')).Status
    $utf8 = [System.Text.UTF8Encoding]::new($false)
    $assets = @($files.Values)
    if ($Installer) {
        # Embed the same (optionally signed) desktop binary as the portable zip.
        $desktop = Join-Path $archive 'gxShell.exe'
        $binaryDefine = "-DARG_WAILS_$($arch.ToUpperInvariant())_BINARY=$desktop"
        $setupName = "gxShell-$arch-installer.exe"
        $setupPath = Join-Path $repo "build/bin/$setupName"
        $previousWrite = [IO.File]::GetLastWriteTimeUtc($setupPath)
        & $MakensisPath $binaryDefine "-DINFO_PRODUCTVERSION=$version" 'build/windows/installer/project.nsi'
        if ($LASTEXITCODE -ne 0) { throw 'NSIS installer build failed' }
        $setup = Get-Item -LiteralPath $setupPath
        if ($setup.Length -eq 0 -or $setup.LastWriteTimeUtc -eq $previousWrite -or
            $setup.VersionInfo.ProductVersion -ne $version -or $setup.VersionInfo.FileVersion -ne $version) {
            throw "NSIS did not produce a fresh $setupName for version $version"
        }
        $installerDest = Join-Path $archive $setupName
        Copy-Item -LiteralPath $setupPath -Destination $installerDest
        if ((Get-FileHash -LiteralPath $setupPath).Hash -ne (Get-FileHash -LiteralPath $installerDest).Hash) {
            throw "Copy checksum mismatch: $setupName"
        }
        $assets += $setupName
        Write-Output "Installer: $setupPath"
    }
    $manifest = @(
        'gxShell local release candidate (not published)',
        "version: $version", "commit: $commit", "dirty: $([bool]$state.Count)",
        "platform: windows/$arch", "built_at_utc: $((Get-Date).ToUniversalTime().ToString('o'))",
        "signing: $sigStatus",
        'desktop: Wails production build; bindings retained',
        'validation: see workspace review report; exact-commit CI required before tagging',
        'smoke: archived CLI version verified; native desktop startup not tested',
        'assets:'
    ) + @($assets | ForEach-Object { "  $_" }) + @('  BUILD-MANIFEST.txt')
    [IO.File]::WriteAllText((Join-Path $archive 'BUILD-MANIFEST.txt'), (($manifest -join "`n") + "`n"), $utf8)
    $inputs = @(Get-ChildItem -LiteralPath $archive | Select-Object -ExpandProperty FullName)
    $package = Join-Path $archive "gxShell-v$version-windows-$arch.zip"
    Invoke-CompressArchiveWithRetry -LiteralPath $inputs -DestinationPath $package
    $checksums = Get-ChildItem -LiteralPath $archive -File -Recurse | Sort-Object FullName | ForEach-Object {
        $relative = $_.FullName.Substring($archive.Length + 1).Replace('\', '/')
        "$((Get-FileHash -LiteralPath $_.FullName -Algorithm SHA256).Hash.ToLowerInvariant())  $relative"
    }
    [IO.File]::WriteAllText((Join-Path $archive 'SHA256SUMS.txt'), (($checksums -join "`n") + "`n"), $utf8)
    [IO.File]::WriteAllText((Join-Path (Split-Path -Parent $archive) 'LATEST.txt'), ($leaf + "`n"), $utf8)
    Write-Output "Archive: $archive"
    Write-Output "Package: $package"
} finally {
    Pop-Location
}
