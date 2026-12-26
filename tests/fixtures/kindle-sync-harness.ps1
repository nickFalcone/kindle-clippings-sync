# Runs the real scripts/kindle-sync.ps1 against fake devices.
# Functions take precedence over cmdlets, so the ones below replace the hardware
# lookups for the script without it needing any test hooks. ASCII only: Windows
# PowerShell 5.1 reads a BOM-less file as ANSI.
param([string]$Script, [string]$ScenarioBase64)

$ErrorActionPreference = 'Stop'
$utf8 = [System.Text.Encoding]::UTF8
$global:Scenario = $utf8.GetString([Convert]::FromBase64String($ScenarioBase64)) | ConvertFrom-Json
$work = Join-Path $env:TEMP ('kindle-sync-test-' + [guid]::NewGuid().ToString('n'))
New-Item -ItemType Directory -Path $work | Out-Null

function Start-Sleep { }

function Get-CimInstance {
	[CmdletBinding()] param($ClassName, $Filter)
	$types = @([regex]::Matches([string]$Filter, 'DriveType\s*=\s*(\d)') | ForEach-Object { [int]$_.Groups[1].Value })
	foreach ($drive in @($global:Scenario.drives)) {
		if ($types.Count -eq 0 -or $types -contains $drive.type) {
			[pscustomobject]@{ DeviceID = $drive.id; DriveType = $drive.type; Drive = $drive }
		}
	}
}

# logical disk -> partition -> disk drive; one partition and disk per parent.
function Get-CimAssociatedInstance {
	[CmdletBinding()] param([Parameter(Position = 0, ValueFromPipeline = $true)]$InputObject, $ResultClassName)
	process {
		if ($ResultClassName -eq 'Win32_DiskPartition') {
			if ($InputObject.Drive.fail -eq 'no-partition') { return }
			foreach ($parent in @($InputObject.Drive.parents)) {
				[pscustomobject]@{ Drive = $InputObject.Drive; Parent = $parent }
			}
		} elseif ($ResultClassName -eq 'Win32_DiskDrive') {
			if ($InputObject.Drive.fail -eq 'no-disk') { return }
			[pscustomobject]@{ PNPDeviceID = 'USBSTOR\DISK\' + $InputObject.Parent; Drive = $InputObject.Drive; Parent = $InputObject.Parent }
		} else { throw "unexpected class $ResultClassName" }
	}
}

function Get-PnpDeviceProperty {
	[CmdletBinding()] param($InstanceId, $KeyName)
	if ($KeyName -ne 'DEVPKEY_Device_Parent') { throw "unexpected key $KeyName" }
	foreach ($drive in @($global:Scenario.drives)) {
		foreach ($parent in @($drive.parents)) {
			if ($InstanceId -ne ('USBSTOR\DISK\' + $parent)) { continue }
			if ($drive.fail -eq 'parent-throws') { throw 'Access denied' }
			if ($drive.fail -eq 'parent-errors') { Write-Error 'Not found'; return }
			if ($drive.fail -eq 'parent-empty') { return [pscustomobject]@{ Data = $null } }
			return [pscustomobject]@{ Data = $parent }
		}
	}
}

function New-FakeItem($Name, $Path, [bool]$IsFileSystem, $Children, $Content) {
	$item = [pscustomobject]@{
		Name = $Name; Path = $Path; IsFileSystem = $IsFileSystem
		IsFolder = ($null -ne $Children); GetFolder = $null; Content = $Content
	}
	if ($null -ne $Children) {
		$folder = [pscustomobject]@{ Children = $Children }
		$folder | Add-Member ScriptMethod Items { $this.Children }
		$item.GetFolder = $folder
	}
	return $item
}

function New-Object {
	[CmdletBinding()] param([Parameter(Position = 0)]$TypeName, $ComObject)
	if (-not $ComObject) { return Microsoft.PowerShell.Utility\New-Object $TypeName }
	$shell = [pscustomobject]@{}
	$shell | Add-Member ScriptMethod NameSpace {
		param($Target)
		if ($Target -ne 17) {
			$dir = [pscustomobject]@{ Dir = $Target }
			$dir | Add-Member ScriptMethod CopyHere {
				param($Item, $Flags)
				$target = Join-Path $this.Dir $Item.Name
				if ($null -eq $Item.Content) { New-Item -ItemType Directory -Path $target | Out-Null }
				else { [System.IO.File]::WriteAllText($target, $Item.Content) }
			}
			return $dir
		}
		$items = @(foreach ($entry in @($global:Scenario.items)) {
			$docs = @()
			# The folder comes first, so the search meets it before the file.
			if ($entry.folder -eq 'reported') { $docs += New-FakeItem 'My Clippings.txt' '' $false @() $null }
			if ($entry.folder -eq 'unreported') { $docs += New-FakeItem 'My Clippings.txt' '' $false $null $null }
			if ($entry.file) { $docs += New-FakeItem 'My Clippings.txt' '' $false $null $entry.file }
			$tree = $docs
			$folders = if ($entry.location) { $entry.location.Split('\') } else { @('documents') }
			for ($i = @($folders).Count - 1; $i -ge 0; $i--) {
				$tree = @(New-FakeItem @($folders)[$i] '' $entry.fs $tree $null)
			}
			$storages = @(foreach ($name in @('Internal Storage', 'SD Card')) {
				$children = @()
				if ($entry.android -eq $name) { $children += New-FakeItem 'Android' '' $entry.fs @() $null }
				if ($name -eq 'Internal Storage') { $children += $tree }
				New-FakeItem $name '' $entry.fs $children $null
			})
			New-FakeItem $entry.name $entry.path $entry.fs $storages $null
		})
		$computer = [pscustomobject]@{ Children = $items }
		$computer | Add-Member ScriptMethod Items { $this.Children }
		return $computer
	}
	return $shell
}

$code = 1
try {
	foreach ($drive in @($global:Scenario.drives)) {
		$letter = $drive.id.TrimEnd(':')
		$root = Join-Path $work "drive-$letter"
		New-Item -ItemType Directory -Path (Join-Path $root 'documents') | Out-Null
		if ($drive.file) {
			[System.IO.File]::WriteAllText((Join-Path $root 'documents\My Clippings.txt'), $drive.file)
		}
		if ($drive.link) {
			# A junction, because creating a symbolic link needs admin rights.
			$link = Join-Path $root $drive.link
			$target = Join-Path $work "target-$letter"
			New-Item -ItemType Directory -Path $target | Out-Null
			[System.IO.File]::WriteAllText((Join-Path $target 'My Clippings.txt'), $drive.file)
			Remove-Item -LiteralPath $link -Recurse -Force
			New-Item -ItemType Junction -Path $link -Target $target | Out-Null
		}
		if ($drive.folder) {
			New-Item -ItemType Directory -Path (Join-Path $root 'documents\My Clippings.txt') | Out-Null
		}
		if ($drive.android) { New-Item -ItemType Directory -Path (Join-Path $root 'Android') | Out-Null }
		New-PSDrive -Name $letter -PSProvider FileSystem -Root $root -Scope Global | Out-Null
	}
	$dest = Join-Path $work 'out\My Clippings.txt'
	$out = Split-Path -Parent $dest
	New-Item -ItemType Directory -Path $out | Out-Null
	switch ($global:Scenario.dest) {
		'absent' { }
		'folder' { New-Item -ItemType Directory -Path $dest | Out-Null }
		default { [System.IO.File]::WriteAllText($dest, 'previous copy') }
	}
	$env:KINDLE_CLIPPINGS_DEST = $dest
	$env:KINDLE_DEVICE_ASINS_DEST = $null

	$global:LASTEXITCODE = 0
	& $Script
	$code = $LASTEXITCODE
	$content = if (Test-Path -LiteralPath $dest -PathType Leaf) { [System.IO.File]::ReadAllText($dest) } else { $null }
	# Every name under the output folder, with a trailing backslash on folders.
	$left = @(Get-ChildItem -LiteralPath $out -Recurse -Force | ForEach-Object {
		if ($_.PSIsContainer) { $_.Name + '\' } else { $_.Name }
	})
	$result = @{ code = $code; dest = $content; left = $left }
	[Console]::Out.WriteLine('RESULT:' + ($result | ConvertTo-Json -Compress))
} finally {
	Remove-Item -LiteralPath $work -Recurse -Force -ErrorAction SilentlyContinue
}
