# kindle-sync.ps1 - pull My Clippings.txt from a USB-connected Kindle (Windows).
#
# Newer Kindle firmware (5.16.2+) uses MTP instead of USB Mass Storage, so the
# device appears under This PC as a portable device, not a drive letter. This
# script copies My Clippings.txt to a local path for the Kindle Clippings Sync
# Obsidian plugin to import.
#
# Intended as the plugin's pre-sync command - Obsidian runs the sync itself
# after this script finishes. Pair with kindle-sync.cmd so the setting can be
# a single path: %USERPROFILE%\Kindle\kindle-sync.cmd
#
# Env:
#   KINDLE_CLIPPINGS_DEST     default %USERPROFILE%\Kindle\My Clippings.txt
#   KINDLE_DEVICE_ASINS_DEST  default <same folder>\device-asins.raw.json

$ErrorActionPreference = 'Stop'
trap {
	[Console]::Error.WriteLine("kindle-sync: $($_.Exception.Message)")
	exit 1
}

function Die([string]$Message) {
	throw $Message
}

function Get-ClippingsDest {
	if ($env:KINDLE_CLIPPINGS_DEST) { return $env:KINDLE_CLIPPINGS_DEST }
	return Join-Path $env:USERPROFILE 'Kindle\My Clippings.txt'
}

function Get-AsinsDest([string]$ClippingsDest) {
	if ($env:KINDLE_DEVICE_ASINS_DEST) { return $env:KINDLE_DEVICE_ASINS_DEST }
	return Join-Path (Split-Path -Parent $ClippingsDest) 'device-asins.raw.json'
}

function Get-AsinFromName([string]$Name) {
	$base = Split-Path -Leaf $Name
	if ($base -match '\.azw3f|\.azw3r|\.apnx') { return $null }
	$best = $null
	for ($i = 0; $i -lt $base.Length; $i++) {
		if ($base[$i] -ne '_') { continue }
		$rest = $base.Substring($i + 1)
		if ($rest.Length -lt 10) { continue }
		$asin = $rest.Substring(0, 10)
		if ($asin -notmatch '^[A-Z0-9]{10}$') { continue }
		$after = if ($rest.Length -eq 10) { '' } else { $rest.Substring(10, 1) }
		if ($after -ne '' -and $after -ne '.') { continue }
		$best = @{ Label = $base.Substring(0, $i); Asin = $asin }
	}
	return $best
}

function ConvertTo-AsinsJson($Entries) {
	$parts = New-Object System.Collections.Generic.List[string]
	foreach ($entry in $Entries) {
		$label = $entry.Label.Replace('\', '\\').Replace('"', '\"')
		$asin = $entry.Asin.Replace('\', '\\').Replace('"', '\"')
		[void]$parts.Add("  {`"label`":`"$label`", `"asin`":`"$asin`"}")
	}
	if ($parts.Count -eq 0) { return "[`n]`n" }
	return "[" + "`n" + ($parts -join ",`n") + "`n]`n"
}

# A source is trusted only if its USB vendor ID is Amazon's (1949), never for its
# name or contents. Any failed or empty lookup rejects it. Hardware that fakes
# the vendor ID is still accepted.
#
# Fire tablets and phones carry that vendor ID too, but any app on them can write
# the file, so they are refused, by USB product ID (which an app cannot change)
# and by the Android folder on their storage. The public USB ID list has Fire
# devices at 0006, 0008, 000a, 0331 and 0800, and Kindles at 0002 and 0004. Some
# Kindles that mount as a drive may use other low IDs, so only the listed Fire
# IDs are refused here.
function Test-AmazonDrive($Disk) {
	try {
		$drives = @($Disk |
			Get-CimAssociatedInstance -ResultClassName Win32_DiskPartition -ErrorAction Stop |
			Get-CimAssociatedInstance -ResultClassName Win32_DiskDrive -ErrorAction Stop)
		if ($drives.Count -eq 0) { return $false }
		foreach ($drive in $drives) {
			$parent = (Get-PnpDeviceProperty -InstanceId $drive.PNPDeviceID -KeyName 'DEVPKEY_Device_Parent' -ErrorAction Stop).Data
			if ($parent -notmatch '^USB\\VID_1949&(?!PID_(0006|0008|000A|0331|0800))') { return $false }
		}
		return -not (Test-Path -LiteralPath "$($Disk.DeviceID)\Android" -PathType Container -ErrorAction Stop)
	} catch {
		return $false
	}
}

# Anchored to This PC's own prefix: network devices are listed there too, as
# "::{...}\uuid:<anything>", and choose that text themselves.
function Test-AmazonPortableDevice($Item) {
	try {
		return $Item.Path -match '^::\{20D04FE0-3AEA-1069-A2D8-08002B30309D\}\\+\?\\usb#vid_1949&'
	} catch {
		return $false
	}
}

# True if the file is on the drive itself, not behind a link. Following a link to
# a network share signs in there as the current user, so each part of the path is
# checked before the next one is looked up through it.
function Test-UnlinkedFile([string]$Drive, [string]$RelativePath) {
	$path = $Drive
	foreach ($part in $RelativePath.Split('\')) {
		$path = "$path\$part"
		try {
			$item = Get-Item -LiteralPath $path -Force -ErrorAction Stop
		} catch {
			return $false
		}
		if ($item.Attributes -band [System.IO.FileAttributes]::ReparsePoint) { return $false }
	}
	# The drive could hold a folder with the wanted name.
	return -not $item.PSIsContainer
}

$script:Ignored = @{}

# Returns Found (an Amazon drive is present) and Clippings (path, or $null).
# Network and optical drives are never a Kindle, and probing them can hang.
function Find-MassStorageClippings {
	$result = @{ Found = $false; Clippings = $null }
	try {
		$disks = @(Get-CimInstance -ClassName Win32_LogicalDisk -Filter 'DriveType=2 OR DriveType=3' -ErrorAction Stop)
	} catch {
		return $result
	}
	foreach ($disk in $disks) {
		$clippings = $null
		foreach ($rel in @('documents\My Clippings.txt', 'My Clippings.txt')) {
			$candidate = "$($disk.DeviceID)\$rel"
			if (Test-UnlinkedFile $disk.DeviceID $rel) {
				$clippings = $candidate
				break
			}
		}
		if (Test-AmazonDrive $disk) {
			$result.Found = $true
			if ($clippings) {
				$result.Clippings = $clippings
				return $result
			}
		} elseif ($clippings -and -not $script:Ignored[$disk.DeviceID]) {
			$script:Ignored[$disk.DeviceID] = $true
			[Console]::Error.WriteLine("kindle-sync: ignoring $clippings - $($disk.DeviceID) is not a verified Kindle")
		}
	}
	return $result
}

function Get-ShellFolderItems($FolderItem) {
	try {
		$folder = $FolderItem.GetFolder
		if ($null -eq $folder) { return @() }
		return @($folder.Items())
	} catch {
		return @()
	}
}

# See Test-AmazonDrive. An MTP Kindle Paperwhite reports 9981, so over MTP every
# ID from 0005 to 0fff is taken to be a Fire device, listed or not.
function Test-FirePortableDevice($Item) {
	if ($Item.Path -match 'usb#vid_1949&pid_0(?!00[0-4])') { return $true }
	foreach ($storage in (Get-ShellFolderItems $Item)) {
		foreach ($child in (Get-ShellFolderItems $storage)) {
			if ($child.Name -eq 'Android' -and $child.IsFolder) { return $true }
		}
	}
	return $false
}

# Only <storage>\documents counts, as in mtp-pull.c: that is where a Kindle keeps
# the file. Case matters: "Documents" is Android's folder.
# The device could also hold a folder named My Clippings.txt.
function Find-DeviceClippings($Device) {
	foreach ($storage in (Get-ShellFolderItems $Device)) {
		foreach ($folder in (Get-ShellFolderItems $storage)) {
			if ($folder.Name -cne 'documents') { continue }
			foreach ($child in (Get-ShellFolderItems $folder)) {
				if ($child.Name -eq 'My Clippings.txt' -and -not $child.IsFolder) { return $child }
			}
		}
	}
	return $null
}

function Add-AsinsFromFolder($FolderItem, [int]$Depth, $Into) {
	if ($Depth -lt 0 -or $null -eq $FolderItem) { return }
	foreach ($child in (Get-ShellFolderItems $FolderItem)) {
		$parsed = Get-AsinFromName $child.Name
		if ($null -ne $parsed) {
			$existing = $Into[$parsed.Asin]
			if ($null -eq $existing -or $parsed.Label.Length -gt $existing.Label.Length) {
				$Into[$parsed.Asin] = $parsed
			}
		}
		try {
			if ($child.IsFolder -and $child.Name -notmatch '\.sdr$') {
				Add-AsinsFromFolder $child ($Depth - 1) $Into
			}
		} catch { }
	}
}

# Returns Device and Clippings: the first Kindle that holds the file. One may be
# connected alongside a charging Fire tablet.
function Find-KindlePortableDevice($Shell) {
	$result = @{ Device = $null; Clippings = $null }
	$computer = $Shell.NameSpace(17)
	if ($null -eq $computer) { return $result }
	foreach ($item in @($computer.Items())) {
		if (-not (Test-AmazonPortableDevice $item)) { continue }
		$clippings = Find-DeviceClippings $item
		if (Test-FirePortableDevice $item) {
			if ($null -ne $clippings -and -not $script:Ignored[$item.Path]) {
				$script:Ignored[$item.Path] = $true
				[Console]::Error.WriteLine("kindle-sync: ignoring My Clippings.txt on $($item.Name) - it looks like a Fire tablet or phone, not a Kindle")
			}
			continue
		}
		$result.Device = $item
		$result.Clippings = $clippings
		if ($null -ne $clippings) { return $result }
	}
	return $result
}

function Copy-MtpItemToFile($Shell, $Item, [string]$DestFile) {
	$destDir = Split-Path -Parent $DestFile
	$stageDir = Join-Path $destDir ('.kindle-sync-tmp-' + [guid]::NewGuid().ToString('n'))
	New-Item -ItemType Directory -Path $stageDir | Out-Null
	try {
		$destNs = $Shell.NameSpace($stageDir)
		if ($null -eq $destNs) { Die "could not open staging folder $stageDir" }
		# 4 = no progress UI, 16 = yes to all
		$destNs.CopyHere($Item, 20)
		$staged = Join-Path $stageDir $Item.Name
		$deadline = (Get-Date).AddSeconds(60)
		$lastSize = -1
		$stable = 0
		while ((Get-Date) -lt $deadline) {
			Start-Sleep -Milliseconds 250
			if (-not (Test-Path -LiteralPath $staged)) { continue }
			$size = (Get-Item -LiteralPath $staged).Length
			if ($size -gt 0 -and $size -eq $lastSize) {
				$stable++
				if ($stable -ge 3) { break }
			} else {
				$stable = 0
				$lastSize = $size
			}
		}
		if (-not (Test-Path -LiteralPath $staged -PathType Leaf)) {
			Die 'MTP copy did not produce a file - unplug/replug the Kindle, tap its connect prompt, and retry'
		}
		if ((Get-Item -LiteralPath $staged).Length -le 0) {
			Die 'fetched an empty file - replug and retry'
		}
		Move-Item -LiteralPath $staged -Destination $DestFile -Force
	} finally {
		Remove-Item -LiteralPath $stageDir -Recurse -Force -ErrorAction SilentlyContinue
	}
}

function Copy-LocalFile([string]$Source, [string]$DestFile) {
	if (-not (Test-Path -LiteralPath $Source -PathType Leaf)) { Die "source disappeared: $Source" }
	$size = (Get-Item -LiteralPath $Source).Length
	if ($size -le 0) { Die 'fetched an empty file - replug and retry' }
	$destDir = Split-Path -Parent $DestFile
	$tmp = Join-Path $destDir ('.clippings.' + $PID + '.tmp')
	Copy-Item -LiteralPath $Source -Destination $tmp -Force
	Move-Item -LiteralPath $tmp -Destination $DestFile -Force
}

function Invoke-Pull([string]$Dest, [string]$AsinsDest) {
	$drive = Find-MassStorageClippings
	$mass = $drive.Clippings
	if ($mass) {
		Write-Host "Fetching My Clippings.txt from the Kindle (mass storage)..."
		Copy-LocalFile $mass $Dest
		$asinMap = @{}
		$root = Split-Path -Parent (Split-Path -Parent $mass)
		if (-not (Test-Path -LiteralPath $root)) { $root = Split-Path -Parent $mass }
		Get-ChildItem -LiteralPath $root -ErrorAction SilentlyContinue | ForEach-Object {
			$parsed = Get-AsinFromName $_.Name
			if ($null -ne $parsed) { $asinMap[$parsed.Asin] = $parsed }
		}
		[System.IO.File]::WriteAllText($AsinsDest, (ConvertTo-AsinsJson $asinMap.Values))
		return
	}

	$shell = New-Object -ComObject Shell.Application
	$portable = Find-KindlePortableDevice $shell
	$kindle = $portable.Device
	if ($null -eq $kindle -and -not $drive.Found) {
		Die 'no Kindle found - is it plugged in, awake, and its connect prompt accepted?'
	}
	$clippings = $portable.Clippings
	if ($null -eq $clippings) {
		Die "'My Clippings.txt' not found on device"
	}
	Write-Host "Fetching My Clippings.txt from $($kindle.Name) (MTP)..."
	Copy-MtpItemToFile $shell $clippings $Dest

	$asinMap = @{}
	Add-AsinsFromFolder $kindle 2 $asinMap
	[System.IO.File]::WriteAllText($AsinsDest, (ConvertTo-AsinsJson $asinMap.Values))
}

$dest = Get-ClippingsDest
$asinsDest = Get-AsinsDest $dest
$destDir = Split-Path -Parent $dest
# Move-Item would put the fetched file inside the folder and report success.
if (Test-Path -LiteralPath $dest -PathType Container) {
	Die "$dest is a folder, not a file - remove it and retry"
}
if (-not (Test-Path -LiteralPath $destDir)) {
	New-Item -ItemType Directory -Path $destDir | Out-Null
}

$pulled = $false
try {
	Invoke-Pull $dest $asinsDest
	$pulled = $true
} catch {
	Start-Sleep -Seconds 3
	try {
		Invoke-Pull $dest $asinsDest
		$pulled = $true
	} catch {
		Die $_.Exception.Message
	}
}

if (-not $pulled -or -not (Test-Path -LiteralPath $dest -PathType Leaf)) {
	Die 'MTP fetch failed - unplug/replug the Kindle, tap its connect prompt, and retry'
}
$bytes = (Get-Item -LiteralPath $dest).Length
if ($bytes -le 0) { Die 'fetched an empty file - replug and retry' }
Write-Host "Copied $bytes bytes to $dest"
if (Test-Path -LiteralPath $asinsDest) {
	$asinBytes = (Get-Item -LiteralPath $asinsDest).Length
	Write-Host "Wrote device ASIN sidecar list to $asinsDest ($asinBytes bytes)"
}
