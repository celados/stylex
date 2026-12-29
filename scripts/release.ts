// Publishes dist/ unless this version is already on the registry: a published version never
// changes. A prerelease goes to `next`, so nobody who asks for the latest gets it.
import { $ } from 'bun'

import manifest from '../package.json'

const { name, publishConfig, version } = manifest
const { registry } = publishConfig
const id = `${name}@${version}`
const found = await $`npm view ${id} version --registry ${registry}`
	.nothrow()
	.quiet()
if (found.exitCode === 0 && found.text().trim() === version)
	console.log(`${id} is already published.`)
else {
	const tag = version.includes('-') ? 'next' : 'latest'
	await $`npm publish --access public --tag ${tag} --registry ${registry}`
	console.log(`Published ${id} as ${tag}.`)
}
