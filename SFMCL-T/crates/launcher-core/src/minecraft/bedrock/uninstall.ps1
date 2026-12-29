$fullName = $env:SFMCL_BEDROCK_INPUT
$packages = @(Get-AppxPackage -Name 'Microsoft.Minecraft*' | Where-Object {
    $_.PackageFullName -eq $fullName -and
    $_.PackageFamilyName -in 'Microsoft.MinecraftUWP_8wekyb3d8bbwe','Microsoft.MinecraftWindowsBeta_8wekyb3d8bbwe'
})
if ($packages.Count -ne 1) { throw '安装记录已变更，请刷新版本列表' }
if ($packages[0].NonRemovable) { throw 'Windows 不允许卸载此应用' }
Remove-AppxPackage -Package $packages[0].PackageFullName -ErrorAction Stop
if (Get-AppxPackage -Name $packages[0].Name | Where-Object { $_.PackageFullName -eq $fullName }) {
    throw 'Windows 未确认卸载成功，请刷新版本列表'
}
