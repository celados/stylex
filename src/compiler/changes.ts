import type { Node } from 'oxc-parser'

import { eachChild, type Module, patternNames, unwrap } from './module.ts'
import { isFunction, mayHoist, scopeNames } from './scope.ts'

const words = (text: string): ReadonlySet<string> => new Set(text.split(' '))
const MUTATORS = words(
	'copyWithin fill pop push reverse shift sort splice unshift',
)
/** Of `Object` and `Reflect`, those that write into their first argument. */
const STATIC_MUTATORS = words(
	'assign defineProperties defineProperty deleteProperty set setPrototypeOf',
)
/** Methods that hand each element to their callback. */
const ITERATORS = words('every filter find findIndex flatMap forEach map some')

const PICKERS = words('at find pop shift')

/** How a value relates to the object a name stands for: it, a part of it, or around it. */
type Relation = 'same' | 'inside' | 'holds'
type Source = { name: string; relation: Relation }
/** Names in scope → one id per declaration; the module's own names are their own id. */
type Scope = ReadonlyMap<string, string>

/** `array`: by a method that changes an array, and is anything else on what is not one. */
type Names = { any: ReadonlySet<string>; array: ReadonlySet<string> }

const known = new WeakMap<Module, Names>()

/**
 * Whether the module's code changes what a top-level name declares: assigns to the name or into
 * its object, under that name, another name given to it, or a parameter it is passed as.
 */
export function changes(module: Module, name: string): keyof Names | undefined {
	let names = known.get(module)
	if (!names) known.set(module, (names = new Changes(module).names()))
	return names.any.has(name)
		? 'any'
		: names.array.has(name)
			? 'array'
			: undefined
}

type Written = { own: Set<string>; inside: Set<string> }

class Changes {
	readonly #module: Module
	readonly #hoists: boolean
	readonly #reassigned = new Set<string>()
	/** Writes to a name's own object, and to one somewhere inside it. */
	readonly #written: Written = { own: new Set(), inside: new Set() }
	readonly #byMethod: Written = { own: new Set(), inside: new Set() }
	readonly #sources = new Map<string, Source[]>()
	/** Functions by the id of the name they have, and the ids of their parameters. */
	readonly #named = new Map<string, Node>()
	readonly #params = new Map<Node, string[][]>()
	readonly #calls: { callee: string | Node; args: Source[][] }[] = []
	#count = 0

	constructor(module: Module) {
		this.#module = module
		this.#hoists = mayHoist(module.code)
	}

	names(): Names {
		this.#visit(this.#module.program, new Map())
		for (const [name, fn] of this.#named)
			this.#alias([`${name}()`], [{ name: resultOf(fn), relation: 'same' }])
		for (const { args, callee } of this.#calls) {
			const fn = typeof callee === 'string' ? this.#named.get(callee) : callee
			const params = (fn && this.#params.get(fn)) ?? []
			for (const [i, ids] of params.entries()) this.#alias(ids, args[i] ?? [])
		}
		return {
			any: new Set([...this.#reassigned, ...this.#reach(this.#written)]),
			array: this.#reach(this.#byMethod),
		}
	}

	/** Every name that stands for an object written to, whichever name it was written under. */
	#reach({ inside, own }: Written): ReadonlySet<string> {
		const queue = [
			...[...own].map((name) => [name, false] as const),
			...[...inside].map((name) => [name, true] as const),
		]
		for (const [name, deep] of queue)
			for (const source of this.#sources.get(name) ?? []) {
				if (source.relation === 'holds' && !deep) continue
				const isDeep = deep || source.relation === 'inside'
				const into = isDeep ? inside : own
				if (into.has(source.name)) continue
				into.add(source.name)
				queue.push([source.name, isDeep])
			}
		return new Set([...own, ...inside])
	}

	#alias(ids: readonly string[], values: readonly Source[]): void {
		if (values.length === 0) return
		for (const id of ids)
			this.#sources.set(id, [...(this.#sources.get(id) ?? []), ...values])
	}

	#visit(node: Node, outer: Scope, around?: Node): void {
		const scope = this.#enter(node, outer)
		const fn = isFunction(node) ? node : around
		switch (node.type) {
			case 'ArrowFunctionExpression':
				if (node.body.type !== 'BlockStatement')
					this.#alias([resultOf(node)], sources(node.body, scope))
				break
			case 'ReturnStatement':
				if (fn) this.#alias([resultOf(fn)], sources(node.argument, scope))
				break
			case 'FunctionDeclaration':
				if (node.id) this.#named.set(id(node.id.name, outer), node)
				break
			case 'VariableDeclarator':
				if (node.init) this.#declare(node.id, node.init, scope)
				break
			case 'AssignmentExpression':
				this.#assign(node.left, scope)
				if (node.left.type === 'MemberExpression')
					this.#alias(
						sources(node.left, scope).map((s) => s.name),
						sources(node.right, scope, 'holds'),
					)
				else this.#declare(node.left, node.right, scope)
				break
			case 'UpdateExpression':
				this.#assign(node.argument, scope)
				break
			case 'UnaryExpression':
				if (node.operator === 'delete') this.#assign(node.argument, scope)
				break
			case 'ForInStatement':
			case 'ForOfStatement':
				if (node.left.type === 'VariableDeclaration')
					for (const { id: pattern } of node.left.declarations)
						this.#alias(
							[...patternNames(pattern)].map((name) => id(name, scope)),
							sources(node.right, scope, 'inside'),
						)
				else this.#assign(node.left, scope)
				break
			case 'CallExpression':
				this.#call(node, scope)
				break
			default:
		}
		eachChild(node, (child) => this.#visit(child, scope, fn))
	}

	/** The scope inside a node: every name it declares gets an id of its own. */
	#enter(node: Node, outer: Scope): Scope {
		const own = scopeNames(node, this.#hoists)
		let scope = outer
		if (own.length > 0) {
			const inner = new Map(outer)
			for (const name of own) inner.set(name, `${name} ${++this.#count}`)
			// A declared function's name belongs to its surroundings.
			if (
				node.type === 'FunctionDeclaration' &&
				node.id &&
				!node.params.some((p) =>
					[...patternNames(p)].includes(node.id?.name ?? ''),
				)
			)
				inner.set(node.id.name, id(node.id.name, outer))
			scope = inner
		}
		if (isFunction(node) && 'params' in node)
			this.#params.set(
				node,
				node.params.map((p) => [...patternNames(p)].map((n) => id(n, scope))),
			)
		return scope
	}

	#declare(pattern: Node, value: Node, scope: Scope): void {
		const names = [...patternNames(pattern)].map((name) => id(name, scope))
		const init = unwrap(value)
		if (pattern.type === 'Identifier' && isFunction(init))
			for (const name of names) this.#named.set(name, init)
		this.#alias(
			names,
			sources(init, scope, pattern.type === 'Identifier' ? 'same' : 'inside'),
		)
	}

	/** Something is written into the object an expression gives. */
	#write(
		node: Node | null | undefined,
		scope: Scope,
		into = this.#written,
	): void {
		if (!node) return
		for (const { name, relation } of sources(node, scope))
			if (relation === 'same') into.own.add(name)
			else if (relation === 'inside') into.inside.add(name)
	}

	#assign(authored: Node | null, scope: Scope): void {
		if (!authored) return
		const node = unwrap(authored)
		switch (node.type) {
			case 'Identifier':
				this.#reassigned.add(id(node.name, scope))
				break
			case 'MemberExpression':
				this.#write(node.object, scope)
				break
			case 'AssignmentPattern':
				this.#assign(node.left, scope)
				break
			case 'RestElement':
				this.#assign(node.argument, scope)
				break
			case 'ArrayPattern':
				for (const element of node.elements) this.#assign(element, scope)
				break
			case 'ObjectPattern':
				for (const p of node.properties)
					this.#assign(p.type === 'RestElement' ? p.argument : p.value, scope)
				break
			default:
		}
	}

	#call(node: Extract<Node, { type: 'CallExpression' }>, scope: Scope): void {
		const callee = unwrap(node.callee)
		const args = node.arguments
		if (callee.type === 'Identifier' || isFunction(callee))
			this.#calls.push({
				callee: callee.type === 'Identifier' ? id(callee.name, scope) : callee,
				args: args.map((arg) => sources(arg, scope)),
			})
		if (callee.type !== 'MemberExpression') return
		const method = memberName(callee)
		const object = unwrap(callee.object)
		if (
			object.type === 'Identifier' &&
			(object.name === 'Object' || object.name === 'Reflect')
		) {
			// A computed name may be any of them.
			if (method === undefined || STATIC_MUTATORS.has(method))
				this.#write(args[0], scope)
			return
		}
		if (method === undefined) return
		if (MUTATORS.has(method)) this.#write(object, scope, this.#byMethod)
		const callback = args[0] && unwrap(args[0])
		if (callback && ITERATORS.has(method))
			this.#calls.push({
				callee:
					callback.type === 'Identifier' ? id(callback.name, scope) : callback,
				args: [sources(object, scope, 'inside'), [], sources(object, scope)],
			})
	}
}

/** The name what a function returns goes by. */
const resultOf = (fn: Node): string => `()@${fn.start}`

const id = (name: string, scope: Scope): string => scope.get(name) ?? name

function memberName(
	node: Extract<Node, { type: 'MemberExpression' }>,
): string | undefined {
	const key = unwrap(node.property)
	if (key.type === 'Literal') return String(key.value)
	return !node.computed && key.type === 'Identifier' ? key.name : undefined
}

/** The names whose object an expression may give, with what the result is to that object. */
function sources(
	authored: Node | null,
	scope: Scope,
	relation: Relation = 'same',
): Source[] {
	if (!authored) return []
	const node = unwrap(authored)
	const within: Relation = relation === 'holds' ? 'holds' : 'inside'
	const around: Relation = relation === 'inside' ? 'same' : 'holds'
	switch (node.type) {
		case 'Identifier':
			return [{ name: id(node.name, scope), relation }]
		case 'MemberExpression':
			return sources(node.object, scope, within)
		case 'ChainExpression':
			return sources(node.expression, scope, relation)
		case 'ConditionalExpression':
			return [
				...sources(node.consequent, scope, relation),
				...sources(node.alternate, scope, relation),
			]
		case 'LogicalExpression':
			return [
				...sources(node.left, scope, relation),
				...sources(node.right, scope, relation),
			]
		case 'AssignmentExpression':
			return sources(node.right, scope, relation)
		case 'SequenceExpression':
			return sources(node.expressions.at(-1) ?? null, scope, relation)
		case 'ArrayExpression':
			return node.elements.flatMap((e) =>
				e?.type === 'SpreadElement'
					? sources(e.argument, scope, 'holds')
					: sources(e, scope, around),
			)
		case 'ObjectExpression':
			return node.properties.flatMap((p) =>
				p.type === 'SpreadElement'
					? sources(p.argument, scope, 'holds')
					: sources(p.value, scope, around),
			)
		case 'CallExpression': {
			const callee = unwrap(node.callee)
			if (callee.type === 'Identifier')
				return [{ name: `${id(callee.name, scope)}()`, relation }]
			if (isFunction(callee)) return [{ name: resultOf(callee), relation }]
			if (callee.type !== 'MemberExpression') return []
			const object = unwrap(callee.object)
			// `Object.freeze(o)` and `o.reverse()` return what they were given.
			if (object.type === 'Identifier' && object.name === 'Object')
				return sources(node.arguments[0] ?? null, scope, relation)
			const method = memberName(callee) ?? ''
			if (MUTATORS.has(method)) return sources(object, scope, relation)
			if (PICKERS.has(method)) return sources(object, scope, within)
			// A new array of the old elements, or of what the callback returns.
			const callback = node.arguments[0] && unwrap(node.arguments[0])
			const results: Source[] =
				callback && ITERATORS.has(method)
					? isFunction(callback)
						? [{ name: resultOf(callback), relation: around }]
						: callback.type === 'Identifier'
							? [{ name: `${id(callback.name, scope)}()`, relation: around }]
							: []
					: []
			return [...sources(object, scope, around), ...results]
		}
		default:
			return []
	}
}
