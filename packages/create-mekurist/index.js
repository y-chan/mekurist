#!/usr/bin/env node
// Creates a Mekurist presentation project: `pnpm create mekurist [directory]`.
import { cp, mkdir, readdir, readFile, rename, rmdir, symlink, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { createInterface } from 'node:readline/promises';
import { fileURLToPath } from 'node:url';

const templateDir = fileURLToPath(new URL('./template/', import.meta.url));
const ownPackage = JSON.parse(await readFile(new URL('./package.json', import.meta.url), 'utf8'));
const defaultDirectory = 'my-presentation';

function packageManager() {
	const agent = process.env.npm_config_user_agent ?? '';
	for (const name of ['pnpm', 'yarn', 'bun']) if (agent.startsWith(`${name}/`)) return name;
	return 'npm';
}

/** npm package names allow lowercase URL-safe characters only. */
function packageName(directory) {
	const name = path.basename(path.resolve(directory)).toLowerCase().replace(/[^a-z0-9._~-]+/g, '-').replace(/^[._-]+|-+$/g, '');
	return name || defaultDirectory;
}

async function askDirectory() {
	if (!process.stdin.isTTY) return defaultDirectory;
	const prompt = createInterface({ input: process.stdin, output: process.stdout });
	try {
		const answer = (await prompt.question(`Project directory (${defaultDirectory}): `)).trim();
		return answer || defaultDirectory;
	} finally {
		prompt.close();
	}
}

async function isEmptyDirectory(directory) {
	try {
		return (await readdir(directory)).every((entry) => entry === '.git' || entry === '.DS_Store');
	} catch (error) {
		if (error.code === 'ENOENT') return true;
		throw error;
	}
}

/**
 * Skills live in `.agents/skills`, where Codex and other agents look for them. Claude Code reads
 * `.claude/skills` only, so link it to the same folder. Where links are not allowed, such as Windows
 * without Developer Mode, AGENTS.md still points every agent to the skill files.
 */
async function linkClaudeSkills(target) {
	const claudeDirectory = path.join(target, '.claude');
	await mkdir(claudeDirectory, { recursive: true });
	try {
		await symlink(path.join('..', '.agents', 'skills'), path.join(claudeDirectory, 'skills'), 'dir');
		return true;
	} catch {
		await rmdir(claudeDirectory);
		return false;
	}
}

async function main() {
	const args = process.argv.slice(2);
	if (args.includes('--help') || args.includes('-h')) {
		console.log('Usage: create-mekurist [directory]\n\nCreates a Mekurist presentation project in the directory.');
		return;
	}
	const directory = args.find((arg) => !arg.startsWith('-')) ?? await askDirectory();
	const target = path.resolve(directory);
	if (!(await isEmptyDirectory(target))) {
		console.error(`${directory} is not empty. Choose a new or empty directory.`);
		process.exitCode = 1;
		return;
	}

	await mkdir(target, { recursive: true });
	await cp(templateDir, target, { recursive: true });
	// npm leaves `.gitignore` out of published packages, so the template keeps it as `_gitignore`.
	await rename(path.join(target, '_gitignore'), path.join(target, '.gitignore'));
	const linkedClaudeSkills = await linkClaudeSkills(target);

	const manifestPath = path.join(target, 'package.json');
	const manifest = JSON.parse(await readFile(manifestPath, 'utf8'));
	manifest.name = packageName(directory);
	manifest.dependencies.mekurist = `^${ownPackage.version}`;
	await writeFile(manifestPath, `${JSON.stringify(manifest, null, 2)}\n`);

	const manager = packageManager();
	const run = manager === 'npm' ? 'npm run' : manager;
	const relative = path.relative(process.cwd(), target) || '.';
	console.log(`\nCreated a Mekurist presentation in ${relative}.\n\nNext steps:\n`);
	if (relative !== '.') console.log(`  cd ${relative.includes(' ') ? JSON.stringify(relative) : relative}`);
	console.log(`  ${manager} install`);
	console.log(`  ${run} dev      # open the editor`);
	console.log(`  ${run} build    # write the presentation to dist/\n`);
	if (!linkedClaudeSkills) console.log('Could not link .claude/skills to .agents/skills; Claude Code finds the skills through AGENTS.md instead.\n');
}

await main();
