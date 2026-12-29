import type { Node } from 'oxc-parser'

import {
	eachChild,
	type Module,
	patternNames,
	rootName,
	unwrap,
} from './module.ts'

const assigned = new WeakMap<Module, ReadonlySet<string>>()

/**
 * Whether anything in the module gives the name another value. A local of the same name counts
 * too: only a function can be asked about, and nobody reuses its name to assign to.
 */
export function isAssigned(module: Module, name: string): boolean {
	let names = assigned.get(module)
	if (!names) {
		const found = new Set<string>()
		const visit = (node: Node): void => {
			const target = targetOf(node)
			for (const one of patternNames(target && unwrap(target))) found.add(one)
			eachChild(node, visit)
		}
		visit(module.program)
		assigned.set(module, (names = found))
	}
	return names.has(name)
}

function targetOf(node: Node): Node | null {
	switch (node.type) {
		case 'AssignmentExpression':
		case 'ForInStatement':
		case 'ForOfStatement':
			return node.left
		case 'UpdateExpression':
			return node.argument
		case 'UnaryExpression':
			return node.operator === 'delete' ? node.argument : null
		default:
			return null
	}
}

/**
 * A statement of the module's own that writes into the object: `sizes.big = 3`. The object is
 * frozen, so any other write throws when it runs; this one can be told right away.
 */
export function writtenAt(module: Module, name: string): Node | undefined {
	return module.program.body.find((statement) => {
		if (statement.type !== 'ExpressionStatement') return false
		const target = targetOf(unwrap(statement.expression))
		return (
			target !== null &&
			unwrap(target).type === 'MemberExpression' &&
			rootName(target) === name
		)
	})
}
