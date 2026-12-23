import { homedir } from 'node:os'
import path from 'node:path'

/**
 * The user-level `NuGet.Config` the .NET CLI reads, below the config files at or above a checkout:
 * `%APPDATA%\NuGet\NuGet.Config` on Windows, `~/.nuget/NuGet/NuGet.Config` elsewhere.
 */
export function userConfigFile(): string {
	const appData = process.env['APPDATA']
	if (process.platform === 'win32' && appData !== undefined) return path.join(appData, 'NuGet', 'NuGet.Config')
	return path.join(homedir(), '.nuget', 'NuGet', 'NuGet.Config')
}
