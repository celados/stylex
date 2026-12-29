import type { Node } from 'oxc-parser'

import { apiName, type Module, rootName, unwrap } from './module.ts'
import { references, type References } from './references.ts'
import { isFunction } from './scope.ts'

const words = (text: string): ReadonlySet<string> => new Set(text.split(' '))
/** Array methods that read, and give a value or an array of their own. */
const READ = words('includes indexOf join keys lastIndexOf length toString')
/** Array methods that give a new array of the same elements. */
const COPY = words(
	'concat entries filter slice toReversed toSorted toSpliced values with',
)
/** Array methods that give one of the elements. */
const PICK = words('at find findLast')
/** Array methods that move the array's own elements about, and give one of them or the array. */
const MOVE = words('pop reverse shift')
/** Array methods that call back with an element, its index and the array. */
const CALL_BACK = words(
	'every filter find findIndex findLast findLastIndex flatMap forEach map some',
)
/** What takes a value and neither keeps nor changes it. */
const HARMLESS = words(
	'Array.isArray Boolean JSON.stringify Number Object.getOwnPropertyNames Object.hasOwn Object.is Object.keys String console.error console.info console.log console.warn structuredClone',
)

/** An object the program builds around ones being followed: what each of its keys may hold. */
class Around {
	readonly at: ReadonlyMap<string, readonly object[]>
	/** Under a key nobody knows. */
	readonly some: readonly object[]
	constructor(
		at: ReadonlyMap<string, readonly object[]>,
		some: readonly object[] = [],
	) {
		this.at = at
		this.some = some
	}
}
/** The objects being followed that a value may be, or be around. */
type Held = readonly object[]

const isObject = (value: unknown): value is object =>
	typeof value === 'object' && value !== null
/** What a style can be read from and code can change: plain objects and arrays. */
const isMutable = (value: unknown): value is object =>
	isObject(value) &&
	(Array.isArray(value) || Object.getPrototypeOf(value) === Object.prototype)

const isArrow = (object: object, key: string): boolean => {
	const value: unknown = Object.hasOwn(object, key)
		? Reflect.get(object, key)
		: undefined
	return isObject(value) && 'isArrow' in value && value.isArrow === true
}

const members = (held: Held): Held =>
	held.flatMap((one) =>
		one instanceof Around
			? [...[...one.at.values()].flat(), ...one.some]
			: Object.values(one).filter(isMutable),
	)

function member(held: Held, key: string | undefined): Held {
	if (key === undefined) return members(held)
	return held.flatMap((one) => {
		if (one instanceof Around) return [...(one.at.get(key) ?? []), ...one.some]
		const value: unknown = Object.hasOwn(one, key)
			? Reflect.get(one, key)
			: undefined
		return isMutable(value) ? [value] : []
	})
}

const around = (held: Held, key?: string): Held =>
	held.length === 0
		? []
		: [
				key === undefined
					? new Around(new Map(), held)
					: new Around(new Map([[key, held]])),
			]
/** A new object with the same members: writing to it leaves the first one alone. */
const copied = (held: Held): Held =>
	held.flatMap((one): Held => {
		if (one instanceof Around) return [one]
		const at = new Map<string, Held>()
		for (const [key, value] of Object.entries(one))
			if (isMutable(value)) at.set(key, [value])
		return at.size > 0 ? [new Around(at)] : []
	})

/**
 * Where the module may change the object a top-level name stands for, or loses sight of it; none
 * when it only reads it. Proved, not searched for: a use that is not known to read is reported.
 */
export function changed(
	module: Module,
	name: string,
	value: unknown,
	isFrozen: boolean,
): Node | undefined {
	const refs = references(module)
	if (isFrozen || !isMutable(value)) {
		// A definition's own result, a function, a string: only a plain write can go wrong.
		return refs.of(name).find((node) => isWritten(refs, node))
	}
	return new Trail(module, refs).name(name, [value], true)
}

const WRITERS =
	/^(?:Object\.(?:assign|definePropert(?:y|ies)|setPrototypeOf)|Reflect\.(?:set|setPrototypeOf|defineProperty|deleteProperty))$/

/** Whether something is written into what `start` names, or into a part of it. */
function isWritten(refs: References, start: Node): boolean {
	if (isPattern(refs, start)) return isAssigned(refs, start)
	let node = start
	for (;;) {
		const parent = refs.parent(node)
		if (!parent) return false
		if (isTarget(parent, node)) return true
		if (parent.type === 'CallExpression' && parent.arguments[0] === node)
			return WRITERS.test(path(parent.callee) ?? '')
		if (
			unwrap(parent) === parent &&
			!(parent.type === 'MemberExpression' && parent.object === node)
		)
			return false
		node = parent
	}
}

/** Whether an identifier stands where a value goes in: a declared name, or one assigned to. */
function isPattern(refs: References, node: Node): boolean {
	const parent = refs.parent(node)
	if (!parent) return true
	switch (parent.type) {
		case 'VariableDeclarator':
		case 'ClassDeclaration':
		case 'ClassExpression':
			return parent.id === node
		case 'FunctionDeclaration':
		case 'FunctionExpression':
		case 'ArrowFunctionExpression':
			return parent.body !== node
		case 'CatchClause':
		case 'ArrayPattern':
		case 'RestElement':
			return true
		case 'AssignmentPattern':
			return parent.left === node
		case 'Property':
			return (
				parent.value === node && refs.parent(parent)?.type === 'ObjectPattern'
			)
		default:
			return isTarget(parent, node) && node.type === 'Identifier'
	}
}

/** Of a name in a pattern: whether the pattern assigns, rather than declares. */
function isAssigned(refs: References, start: Node): boolean {
	let node = start
	for (;;) {
		const parent = refs.parent(node)
		if (!parent) return false
		if (isTarget(parent, node)) return true
		if (!/Pattern$|^Property$|^RestElement$/.test(parent.type)) return false
		node = parent
	}
}

/** Whether `parent` writes to the place `node` names. */
function isTarget(parent: Node, node: Node): boolean {
	switch (parent.type) {
		case 'AssignmentExpression':
		case 'ForInStatement':
		case 'ForOfStatement':
			return parent.left === node
		case 'UpdateExpression':
			return true
		case 'UnaryExpression':
			return parent.operator === 'delete'
		default:
			return false
	}
}

/** `Object.assign` for that expression, or a plain name. */
function path(node: Node): string | undefined {
	const inner = unwrap(node)
	if (inner.type === 'Identifier') return inner.name
	if (inner.type !== 'MemberExpression') return undefined
	const key = memberKey(inner)
	const object = path(inner.object)
	return key === undefined || object === undefined
		? undefined
		: `${object}.${key}`
}

function memberKey(
	node: Extract<Node, { type: 'MemberExpression' }>,
): string | undefined {
	const key = unwrap(node.property)
	if (key.type === 'Literal') return String(key.value)
	return !node.computed && key.type === 'Identifier' ? key.name : undefined
}

function propertyKey(
	node: Extract<Node, { type: 'Property' }>,
): string | undefined {
	const key = unwrap(node.key)
	if (key.type === 'Literal') return String(key.value)
	return !node.computed && key.type === 'Identifier' ? key.name : undefined
}

/** Follows objects through the module. Every method returns the node that may change one. */
class Trail {
	readonly #module: Module
	readonly #refs: References
	/** What each name was already followed with. */
	readonly #seen = new Map<string, Set<object>>()
	#depth = 0

	constructor(module: Module, refs: References) {
		this.#module = module
		this.#refs = refs
	}

	name(id: string, held: Held, own = false): Node | undefined {
		const seen = this.#seen.get(id) ?? new Set()
		this.#seen.set(id, seen)
		const fresh = held.filter((one) => !seen.has(one))
		if (fresh.length === 0) return undefined
		for (const one of fresh) seen.add(one)
		for (const node of this.#refs.of(id)) {
			if (isPattern(this.#refs, node)) {
				if (own && isAssigned(this.#refs, node)) return node
				// Another value for a name that had this one.
				continue
			}
			const found = this.#from(node, fresh)
			if (found) return found
		}
		return undefined
	}

	/** Where the value of `node` goes. */
	#from(node: Node, held: Held): Node | undefined {
		if (held.length === 0) return undefined
		if (this.#depth > 100) return node
		this.#depth++
		try {
			return this.#next(node, held)
		} finally {
			this.#depth--
		}
	}

	#next(node: Node, held: Held): Node | undefined {
		const parent = this.#refs.parent(node)
		if (!parent) return node
		switch (parent.type) {
			case 'TSAsExpression':
			case 'TSSatisfiesExpression':
			case 'TSNonNullExpression':
			case 'TSTypeAssertion':
			case 'ParenthesizedExpression':
			case 'ChainExpression':
			case 'LogicalExpression':
				return this.#from(parent, held)
			case 'ConditionalExpression':
				return parent.test === node ? undefined : this.#from(parent, held)
			case 'SequenceExpression':
				return parent.expressions.at(-1) === node
					? this.#from(parent, held)
					: undefined
			case 'BinaryExpression':
			case 'UnaryExpression':
			case 'TemplateLiteral':
			case 'ExpressionStatement':
			case 'IfStatement':
			case 'WhileStatement':
			case 'DoWhileStatement':
			case 'ForStatement':
			case 'SwitchStatement':
			case 'SwitchCase':
			case 'ExportSpecifier':
			case 'ExportDefaultDeclaration':
			case 'ForInStatement':
				return undefined
			case 'MemberExpression':
				return this.#member(parent, node, held)
			case 'VariableDeclarator':
				return this.#bind(parent.id, held)
			case 'AssignmentPattern':
				return this.#bind(parent.left, held)
			case 'AssignmentExpression':
				if (parent.left === node) return node
				return parent.left.type === 'MemberExpression'
					? node
					: (this.#bind(parent.left, held) ?? this.#from(parent, held))
			case 'ForOfStatement':
				return this.#bind(parent.left, members(held))
			case 'ArrayExpression':
				return this.#from(
					parent,
					// A hole or a spread before it moves an element.
					around(
						held,
						parent.elements.some((e) => !e || e.type === 'SpreadElement')
							? undefined
							: String(parent.elements.findIndex((e) => e === node)),
					),
				)
			case 'Property': {
				if (parent.key === node && parent.computed) return undefined
				const object = this.#refs.parent(parent)
				return object?.type === 'ObjectExpression'
					? this.#from(object, around(held, propertyKey(parent)))
					: node
			}
			case 'SpreadElement': {
				const into = this.#refs.parent(parent)
				if (into?.type === 'ObjectExpression')
					return this.#from(into, copied(held))
				const inner = members(held)
				if (into?.type === 'ArrayExpression')
					return this.#from(into, around(inner))
				return inner.length > 0 ? node : undefined
			}
			case 'JSXSpreadAttribute':
				return members(held).length > 0 ? node : undefined
			case 'ArrowFunctionExpression':
				// A parameter's default is an `AssignmentPattern`, so this is the body.
				return this.#returned(parent, held) ? node : undefined
			case 'ReturnStatement': {
				let fn = this.#refs.parent(parent)
				while (fn && !isFunction(fn)) fn = this.#refs.parent(fn)
				return fn && !this.#returned(fn, held) ? undefined : node
			}
			case 'CallExpression':
				return this.#argument(parent, node, held)
			case 'NewExpression':
				// `new Set(names)`, `new Map(entries)`: what they hold may be handed on.
				return parent.callee.type === 'Identifier' &&
					/^(?:Map|Set)$/.test(parent.callee.name) &&
					members(members(held)).length === 0 &&
					members(held).every(
						(one) => Array.isArray(one) || one instanceof Around,
					)
					? undefined
					: node
			default:
				return node
		}
	}

	#member(
		parent: Extract<Node, { type: 'MemberExpression' }>,
		node: Node,
		held: Held,
	): Node | undefined {
		// As a key it is only turned into text.
		if (parent.object !== node) return undefined
		let outer: Node = parent
		let above = this.#refs.parent(outer)
		while (above && unwrap(above) !== above) {
			outer = above
			above = this.#refs.parent(outer)
		}
		const key = memberKey(parent)
		if (above && isTarget(above, outer))
			// Its own members may change; what it was made of stays.
			return held.every((one) => one instanceof Around) ? undefined : parent
		if (above?.type === 'CallExpression' && above.callee === outer)
			return this.#method(above, key, held, node)
		return this.#from(outer, member(held, key))
	}

	/** `held.method(…)`. */
	#method(
		call: Extract<Node, { type: 'CallExpression' }>,
		method: string | undefined,
		held: Held,
		node: Node,
	): Node | undefined {
		if (method === undefined) return node
		// An arrow function of the object does not know the object.
		if (held.every((one) => isArrow(one, method))) return undefined
		const isArray = held.every(
			(one) => Array.isArray(one) || one instanceof Around,
		)
		if (!isArray) return node
		const inside = members(held)
		if (CALL_BACK.has(method) || method === 'reduce') {
			const [first] = call.arguments
			const callback = first && this.#function(first)
			if (!callback) {
				// `filter(Boolean)` takes the element alone.
				const isPlain = first?.type === 'Identifier' && HARMLESS.has(first.name)
				if (!isPlain) return node
			} else {
				const from = method === 'reduce' ? 1 : 0
				const found =
					this.#parameter(callback, from, inside) ??
					this.#parameter(callback, from + 2, held) ??
					(method === 'reduce'
						? this.#parameter(callback, 0, inside)
						: undefined)
				if (found) return found
			}
			if (method === 'reduce' || PICK.has(method))
				return this.#from(call, inside)
		}
		if (method === 'flat')
			return call.arguments.length > 0
				? node
				: this.#from(call, around([...inside, ...members(inside)]))
		if (COPY.has(method)) {
			const each = method === 'entries' ? around(inside, '1') : inside
			return this.#from(call, around(each))
		}
		if (PICK.has(method)) return this.#from(call, inside)
		// An array of the program's own; where each element is has to be unknown already.
		if (
			MOVE.has(method) &&
			held.every((one) => one instanceof Around && one.at.size === 0)
		)
			return this.#from(call, method === 'reverse' ? held : inside)
		return READ.has(method) || CALL_BACK.has(method) ? undefined : node
	}

	/** `f(…, held, …)`. */
	#argument(
		call: Extract<Node, { type: 'CallExpression' }>,
		node: Node,
		held: Held,
	): Node | undefined {
		const index = call.arguments.findIndex((arg) => arg === node)
		if (call.arguments.slice(0, index).some((a) => a.type === 'SpreadElement'))
			return node
		const callee = unwrap(call.callee)
		const root = rootName(callee)
		const isGlobal =
			root !== undefined &&
			!this.#isLocal(callee) &&
			!this.#module.bindings.has(root)
		if (isGlobal) {
			if (apiName(this.#module, callee)) return undefined
			const name = path(callee) ?? ''
			if (HARMLESS.has(name)) return undefined
			// Onto a new object: it takes the members, and this one stays as it is.
			if (
				name === 'Object.assign' &&
				index > 0 &&
				call.arguments[0]?.type === 'ObjectExpression'
			)
				return this.#from(call, copied(held))
			if (index === 0)
				switch (name) {
					case 'Object.freeze':
						return this.#from(call, held)
					case 'Object.values':
						return this.#from(call, around(members(held)))
					case 'Object.entries':
						return this.#from(call, around(around(members(held), '1')))
					case 'Object.fromEntries':
						return this.#from(call, around(members(members(held))))
					case 'Array.from': {
						const [, mapper] = call.arguments
						if (!mapper) return this.#from(call, around(members(held)))
						const fn = this.#function(mapper)
						return fn ? this.#parameter(fn, 0, members(held)) : node
					}
					default:
				}
			return node
		}
		const fn = this.#function(callee)
		return fn ? this.#parameter(fn, index, held) : node
	}

	/** Whether the callee starts from a name a function or block declares. */
	#isLocal(callee: Node): boolean {
		let node = unwrap(callee)
		while (node.type === 'MemberExpression') node = unwrap(node.object)
		return this.#refs.id(node)?.includes(' ') ?? false
	}

	/** The function an expression is, when it can be nothing else. */
	#function(authored: Node): Node | undefined {
		const node = unwrap(authored)
		if (isFunction(node)) return node
		const id = node.type === 'Identifier' ? this.#refs.id(node) : undefined
		if (!id) return undefined
		let found: Node | undefined
		for (const ref of this.#refs.of(id)) {
			const parent = this.#refs.parent(ref)
			if (!parent || isTarget(parent, ref)) return undefined
			const value =
				parent.type === 'FunctionDeclaration' && parent.id === ref
					? parent
					: parent.type === 'VariableDeclarator' && parent.id === ref
						? parent.init && unwrap(parent.init)
						: undefined
			if (value) found = found || !isFunction(value) ? undefined : value
		}
		return found
	}

	#parameter(fn: Node, index: number, held: Held): Node | undefined {
		if (held.length === 0) return undefined
		if (!('params' in fn) || !isFunction(fn)) return fn
		// `arguments` reaches it without a parameter.
		if (
			fn.type !== 'ArrowFunctionExpression' &&
			/\barguments\b/.test(this.#module.code.slice(fn.start, fn.end))
		)
			return fn
		for (const [i, param] of fn.params.entries()) {
			if (param.type === 'RestElement' && index >= i)
				return this.#bind(param.argument, around(held, String(index - i)))
			if (i === index) return this.#bind(param, held)
		}
		return undefined
	}

	/** Follows what a function returns to where it is called; true when that is not known. */
	#returned(fn: Node, held: Held): boolean {
		if (held.length === 0) return false
		if (!isFunction(fn) || ('async' in fn && fn.async)) return true
		let outer = fn
		let parent = this.#refs.parent(outer)
		while (parent && unwrap(parent) !== parent) {
			outer = parent
			parent = this.#refs.parent(outer)
		}
		if (parent?.type === 'CallExpression') {
			if (parent.callee === outer) return !!this.#from(parent, held)
			const callee = unwrap(parent.callee)
			const method =
				callee.type === 'MemberExpression' ? memberKey(callee) : undefined
			if (parent.arguments[0] !== outer || !method) return true
			if (method === 'map') return !!this.#from(parent, around(held))
			// Only looked at for whether it is true.
			return !CALL_BACK.has(method) || method === 'flatMap'
		}
		const name =
			fn.type === 'FunctionDeclaration'
				? fn.id
				: parent?.type === 'VariableDeclarator' &&
					  parent.id.type === 'Identifier'
					? parent.id
					: undefined
		const id = name && this.#refs.id(name)
		if (!id) return true
		return this.#refs.of(id).some((ref) => {
			const use = this.#refs.parent(ref)
			if (!use || ref === name || use.type === 'ExportSpecifier') return false
			return use.type === 'CallExpression' && use.callee === ref
				? !!this.#from(use, held)
				: true
		})
	}

	/** Gives a pattern's names the parts they take. */
	#bind(authored: Node, held: Held): Node | undefined {
		if (held.length === 0) return undefined
		const pattern = unwrap(authored)
		switch (pattern.type) {
			case 'Identifier': {
				const id = this.#refs.id(pattern)
				return id ? this.name(id, held) : pattern
			}
			case 'VariableDeclaration': {
				const [first] = pattern.declarations
				return first && this.#bind(first.id, held)
			}
			case 'AssignmentPattern':
				return this.#bind(pattern.left, held)
			case 'ObjectPattern':
				for (const part of pattern.properties) {
					const found =
						part.type === 'RestElement'
							? this.#bind(part.argument, copied(held))
							: this.#bind(part.value, member(held, propertyKey(part)))
					if (found) return found
				}
				return undefined
			case 'ArrayPattern':
				for (const [i, part] of pattern.elements.entries()) {
					if (!part) continue
					const found =
						part.type === 'RestElement'
							? this.#bind(part.argument, around(members(held)))
							: this.#bind(part, member(held, String(i)))
					if (found) return found
				}
				return undefined
			default:
				return pattern
		}
	}
}
