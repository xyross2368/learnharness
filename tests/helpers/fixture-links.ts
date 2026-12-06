import { symlinkSync } from "node:fs";

export function linkFixtureDirectory(target: string, alias: string): void {
	symlinkSync(target, alias, process.platform === "win32" ? "junction" : "dir");
}

/** Windows requires additional privileges for file links even when directory junctions are available. */
export function tryLinkFixtureFile(target: string, alias: string): boolean {
	try {
		symlinkSync(target, alias, "file");
		return true;
	} catch (error) {
		if (process.platform === "win32" && (error as NodeJS.ErrnoException).code === "EPERM") return false;
		throw error;
	}
}
