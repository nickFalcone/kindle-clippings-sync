# Install the Windows Kindle helper into %USERPROFILE%\Kindle. Safe to run again
# to update it.
#
#   irm https://raw.githubusercontent.com/nickFalcone/kindle-clippings-sync/main/scripts/install-windows.ps1 | iex
#
# Run from a clone, it copies the files beside it; otherwise it downloads them.
#
# Env:
#   KINDLE_SYNC_REF  branch or tag to download from (default main)

# Under iex this runs in the user's own session. The script block keeps the
# variables out of it, and "exit" would close their window, so errors throw.
& {
	$ErrorActionPreference = 'Stop'
	$names = 'kindle-sync.ps1', 'kindle-sync.cmd'
	$dest = Join-Path $env:USERPROFILE 'Kindle'
	New-Item -ItemType Directory -Force -Path $dest | Out-Null

	# $PSScriptRoot is empty under iex.
	$here = $PSScriptRoot
	$isClone = [bool]$here
	foreach ($name in $names) {
		if ($isClone) { $isClone = Test-Path -LiteralPath (Join-Path $here $name) }
	}

	$ref = if ($env:KINDLE_SYNC_REF) { $env:KINDLE_SYNC_REF } else { 'main' }
	$url = "https://raw.githubusercontent.com/nickFalcone/kindle-clippings-sync/$ref/scripts"
	$suffix = '.' + [guid]::NewGuid().ToString('n') + '.tmp'
	$protocol = [Net.ServicePointManager]::SecurityProtocol
	try {
		if (-not $isClone) {
			Write-Host "Downloading the helper from $url"
			# GitHub needs TLS 1.2, which older Windows 10 builds leave off.
			[Net.ServicePointManager]::SecurityProtocol = $protocol -bor [Net.SecurityProtocolType]::Tls12
		}
		foreach ($name in $names) {
			$temp = Join-Path $dest ($name + $suffix)
			if ($isClone) {
				Copy-Item -LiteralPath (Join-Path $here $name) -Destination $temp
			} else {
				Invoke-WebRequest -UseBasicParsing -Uri "$url/$name" -OutFile $temp
			}
		}

		# The repository stores LF, which cmd.exe does not read reliably.
		$cmd = Join-Path $dest ('kindle-sync.cmd' + $suffix)
		$text = [IO.File]::ReadAllText($cmd) -replace '\r?\n', "`r`n"
		[IO.File]::WriteAllText($cmd, $text, [Text.Encoding]::ASCII)

		foreach ($name in $names) {
			Move-Item -Force -LiteralPath (Join-Path $dest ($name + $suffix)) -Destination (Join-Path $dest $name)
		}
	} finally {
		[Net.ServicePointManager]::SecurityProtocol = $protocol
		foreach ($name in $names) {
			Remove-Item -Force -LiteralPath (Join-Path $dest ($name + $suffix)) -ErrorAction SilentlyContinue
		}
	}

	Write-Host "Installed the Windows helper to $dest"
	Write-Host ""
	Write-Host 'In Obsidian (Windows) -> Settings -> Kindle Clippings Sync, click "Use standard'
	Write-Host 'helper", or enter these yourself:'
	Write-Host ""
	Write-Host "  Path to My Clippings.txt:"
	Write-Host "    %USERPROFILE%\Kindle\My Clippings.txt"
	Write-Host ""
	Write-Host "  Pre-sync command:"
	Write-Host '    "%USERPROFILE%\Kindle\kindle-sync.cmd"'
	Write-Host ""
	Write-Host "Those two settings are stored per OS; your Mac paths stay as they are."
	Write-Host "Then plug in the Kindle, sync, and approve the pre-sync command when asked."
}
