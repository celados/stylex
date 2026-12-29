import type { Node } from 'oxc-parser'

import type { Rule } from './rule.ts'

import { isRelation, when } from './condition.ts'
import { locate, MissingStyle, StylexError } from './error.ts'
import {
	createTheme,
	defineVars,
	keyframes,
	positionTry,
	typed,
	Typed,
	VarGroup,
	type VarOptions,
	viewTransitionClass,
	type Type,
} from './globals.ts'
import { hash } from './hash.ts'
import {
	apiName,
	eachChild,
	type Module,
	patternNames,
	rootName,
	unwrap,
} from './module.ts'
import {
	compileStyle,
	Dynamic,
	Fallbacks,
	type RawStyle,
	type Style,
} from './style.ts'
import { Chain, firstThatWorks } from './value.ts'
import { isAssigned, writtenAt } from './writes.ts'

/** Thrown when evaluation needs an import nobody has resolved yet; the caller resolves and retries. */
export class Unresolved extends Error {
	readonly specifier: string
	readonly importer: string
	constructor(specifier: string, importer: string) {
		super(`Unresolved import ${specifier}`)
		this.specifier = specifier
		this.importer = importer
	}
}

export type Program = VarOptions & {
	/** The module a specifier leads to; throws `Unresolved` when it is not known yet. */
	load(specifier: string, importer: string): Module
	/** What `stylex.defineVars` in this file derives names from: package name and path. */
	fileId(file: string): string
	values: Map<string, Evaluated>
}

/** A top-level constant that holds an object or an array. */
export type Constant = { module: Module; name: string }

/** A value with everything the sheet needs for it to mean something. */
export type Evaluated = {
	value: unknown
	rules: Map<string, Rule>
	files: Set<string>
	/** The registered variables it reads. */
	types: Map<string, Type>
	/**
	 * The objects and arrays it reads from. Code could change one, so the module that declares it
	 * freezes it: what a style was compiled from is then what the program has.
	 */
	frozen: Map<string, Constant>
	/** A definition is compiled in its own module, which freezes what it reads there. */
	isDefinition: boolean
}

/** `stylex.defineMarker()`: a class other elements' conditions look for. */
export class Marker {
	readonly className: string
	constructor(className: string) {
		this.className = className
	}
}
export class Theme {
	readonly className: string
	readonly group: string
	constructor(className: string, group: string) {
		this.className = className
		this.group = group
	}
}
export type DynamicStyle = { style: Style; fn: Node; expressions: Node[] }
/** What `stylex.create` returns. */
export class Styles {
	readonly entries: ReadonlyMap<string, Style | DynamicStyle>
	constructor(entries: ReadonlyMap<string, Style | DynamicStyle>) {
		this.entries = entries
	}
}

class Namespace {
	readonly module: Module
	constructor(module: Module) {
		this.module = module
	}
}
class Fn {
	readonly params: readonly Node[]
	readonly body: Node
	readonly scope: Scope
	constructor(params: readonly Node[], body: Node, scope: Scope) {
		this.params = params
		this.body = body
		this.scope = scope
	}
}

type Origin = { module: Module; name: string }
type Scope = {
	module: Module
	locals: ReadonlyMap<string, unknown> | undefined
	/** Parameters of the dynamic style being compiled: known only at run time. */
	unknown?: ReadonlySet<string>
}

/** A local that is declared further down: reading it now throws in JavaScript. */
const NOT_YET = Symbol('not yet')

const ONLY_CONSTANTS =
	'A function used in styles may only declare constants and return.'

const refuse = (message: string): never => {
	throw new StylexError(message)
}

/** Evaluates the static expressions of a program's modules, one value at a time. */
export class Evaluator {
	readonly program: Program
	/** What the value being evaluated has needed so far. */
	#needs: Evaluated = {
		value: undefined,
		rules: new Map(),
		files: new Set(),
		types: new Map(),
		frozen: new Map(),
		isDefinition: false,
	}
	#running = new Set<string>()

	constructor(program: Program) {
		this.program = program
	}

	/** The value a module binds to `name`, with the rules and files it depends on. */
	binding(module: Module, name: string): Evaluated {
		const id = `${module.file}\0${name}`
		const known = this.program.values.get(id)
		if (known) return known
		if (this.#running.has(id))
			refuse(`\`${name}\` in ${module.file} depends on itself.`)
		this.#running.add(id)
		try {
			const found = this.collect(module, () => this.#bind(module, name))
			const binding = module.bindings.get(name)
			if (binding?.kind === 'value') {
				this.#refuseRemembered(name, found)
				const init = unwrap(binding.init)
				if (init.type === 'CallExpression' && apiName(module, init.callee)) {
					refuseForeign(module, found)
					found.isDefinition = true
				} else if (isMutable(found.value)) {
					const at = writtenAt(module, name)
					if (at)
						locate(module.file, at, () =>
							refuse(
								`This changes \`${name}\`, and a style reads what it is declared as.`,
							),
						)
					found.frozen.set(id, { module, name })
				}
			}
			this.program.values.set(id, found)
			return found
		} finally {
			this.#running.delete(id)
		}
	}

	/**
	 * A function kept in a constant remembers the names around it, and nothing can freeze those:
	 * each has to be a value that stays, or an object frozen where it is declared.
	 */
	#refuseRemembered(name: string, { frozen, value }: Evaluated): void {
		const kept = new Set<object>()
		const keep = (one: unknown): void => {
			if (!isMutable(one) || kept.has(one)) return
			kept.add(one)
			for (const inner of Object.values(one)) keep(inner)
		}
		keep(value)
		for (const id of frozen.keys()) keep(this.program.values.get(id)?.value)
		const seen = new Set<object>()
		const visit = (one: unknown, local?: string): void => {
			if (one instanceof Fn) {
				if (seen.has(one)) return
				seen.add(one)
				const { body, params, scope } = one
				for (const [own, held] of scope.locals ?? []) {
					const names = new Set([own])
					if (![body, ...params].some((node) => mentions(node, names))) continue
					if (isAssigned(scope.module, own)) refuseHeld(name, own)
					visit(held, own)
				}
			} else if (isMutable(one) && !seen.has(one)) {
				seen.add(one)
				if (local !== undefined && !kept.has(one)) refuseHeld(name, local)
				for (const inner of Object.values(one)) visit(inner, local)
			}
		}
		visit(value)
	}

	/** Runs `evaluate`, collecting its rules and files apart from the surrounding value's. */
	collect(module: Module, evaluate: () => unknown): Evaluated {
		const outer = this.#needs
		const own: Evaluated = {
			value: undefined,
			rules: new Map(),
			files: new Set([module.file]),
			types: new Map(),
			frozen: new Map(),
			isDefinition: false,
		}
		this.#needs = own
		try {
			own.value = evaluate()
			return own
		} finally {
			this.#needs = outer
		}
	}

	#use(found: Evaluated): unknown {
		for (const [key, rule] of found.rules) this.#needs.rules.set(key, rule)
		for (const file of found.files) this.#needs.files.add(file)
		for (const [name, type] of found.types) this.#needs.types.set(name, type)
		if (!found.isDefinition)
			for (const [id, constant] of found.frozen)
				this.#needs.frozen.set(id, constant)
		return found.value
	}

	#emit = (rule: Rule): void => {
		this.#needs.rules.set(rule.key, rule)
	}

	#bind(module: Module, name: string): unknown {
		const binding = module.bindings.get(name)
		if (!binding)
			return refuse(
				module.namespaces.has(name) || module.named.has(name)
					? `\`${name}\` is used as a value; call it.`
					: `\`${name}\` is not declared at the top level of ${module.file}.`,
			)
		switch (binding.kind) {
			case 'import':
				return this.#import(module, binding.from, binding.name)
			case 'function':
				return isAssigned(module, name)
					? refuse(`\`${name}\` is changed, so what it does is not known.`)
					: new Fn(binding.params, binding.body, { module, locals: undefined })
			case 'opaque':
				return refuse(
					`\`${name}\` ${binding.why}, so its value is not known when compiling.`,
				)
			case 'value':
				return this.expression(
					binding.init,
					{ module, locals: undefined },
					name,
				)
			default: {
				const never: never = binding
				return never
			}
		}
	}

	#import(module: Module, from: string, name: string): unknown {
		const target = this.program.load(from, module.file)
		this.#needs.files.add(target.file)
		return this.#exported(target, name)
	}

	#exported(module: Module, name: string): unknown {
		if (name === '*') return new Namespace(module)
		const files = new Set<string>()
		const found = this.#origin(module, name, files, new Set())
		if (!found) return refuse(`${module.file} has no export \`${name}\`.`)
		for (const file of files) this.#needs.files.add(file)
		return found.name === '*'
			? new Namespace(found.module)
			: this.#use(this.binding(found.module, found.name))
	}

	/** The declaration an export leads to, through every module that passes it on. */
	#origin(
		module: Module,
		name: string,
		files: Set<string>,
		seen: Set<string>,
	): Origin | undefined {
		const at = `${module.file}\0${name}`
		if (seen.has(at)) return undefined
		seen.add(at)
		files.add(module.file)
		const own = module.exports.get(name)
		const passed = own?.kind === 'local' ? module.bindings.get(own.name) : own
		if (own?.kind === 'local' && !(passed && 'from' in passed))
			return { module, name: own.name }
		if (passed && 'from' in passed) {
			const target = this.program.load(passed.from, module.file)
			return passed.name === '*'
				? { module: target, name: '*' }
				: this.#origin(target, passed.name, files, seen)
		}
		if (name === 'default') return undefined
		let found: Origin | undefined
		for (const from of module.stars) {
			const target = this.program.load(from, module.file)
			const next = this.#origin(target, name, files, new Set(seen))
			if (!next) continue
			if (found && (found.module !== next.module || found.name !== next.name))
				return refuse(
					`${module.file} passes on two different exports \`${name}\` (${found.module.file}, ${next.module.file}).`,
				)
			found = next
		}
		return found
	}

	/** `name` is the binding the expression initialises: `defineVars` derives its names from it. */
	expression(authored: Node, scope: Scope, name?: string): unknown {
		const node = unwrap(authored)
		return locate(scope.module.file, node, () =>
			this.#expression(node, scope, name),
		)
	}

	#expression(node: Node, scope: Scope, name?: string): unknown {
		switch (node.type) {
			case 'Literal':
				if (node.value instanceof RegExp || typeof node.value === 'bigint')
					return refuse('This literal has no meaning in a style.')
				return node.value
			case 'TemplateLiteral':
				return node.quasis
					.map((quasi, i) => {
						const inner = node.expressions[i]
						return `${quasi.value.cooked ?? ''}${inner ? this.#text(inner, scope) : ''}`
					})
					.join('')
			case 'Identifier':
				return this.#identifier(node.name, scope)
			case 'UnaryExpression': {
				const value = this.expression(node.argument, scope)
				if (node.operator === '!') return !value
				if (node.operator === 'void') return undefined
				if (typeof value !== 'number')
					return refuse(`\`${node.operator}\` needs a number.`)
				if (node.operator === '-') return -value
				if (node.operator === '+') return value
				return refuse(
					`\`${node.operator}\` cannot be evaluated when compiling.`,
				)
			}
			case 'BinaryExpression':
				return binary(
					node.operator,
					this.expression(node.left, scope),
					this.expression(node.right, scope),
				)
			case 'LogicalExpression': {
				const left = this.expression(node.left, scope)
				if (node.operator === '&&')
					return left ? this.expression(node.right, scope) : left
				if (node.operator === '||')
					return left ? left : this.expression(node.right, scope)
				return left ?? this.expression(node.right, scope)
			}
			case 'ConditionalExpression':
				return this.expression(
					this.expression(node.test, scope) ? node.consequent : node.alternate,
					scope,
				)
			case 'ArrayExpression':
				return node.elements.flatMap((element) => {
					if (!element)
						return refuse('An array with holes has no meaning in a style.')
					if (element.type !== 'SpreadElement')
						return [this.expression(element, scope)]
					const inner = this.expression(element.argument, scope)
					return Array.isArray(inner)
						? inner
						: refuse('Only an array can be spread here.')
				})
			case 'ObjectExpression':
				return this.#object(node, scope)
			case 'MemberExpression':
				return this.#member(node, scope)
			case 'ArrowFunctionExpression':
			case 'FunctionExpression':
				if (!node.body || node.async || node.generator || node.id)
					return refuse(
						'Only a plain function without a name of its own can run when compiling.',
					)
				return new Fn(node.params, node.body, scope)
			case 'CallExpression':
				return this.#call(node, scope, name)
			default:
				return refuse(
					`${node.type} cannot be evaluated when compiling. A style is built from literals, constants, imports of them and small pure functions.`,
				)
		}
	}

	#text(node: Node, scope: Scope): string {
		const value = this.expression(node, scope)
		if (typeof value === 'string' || typeof value === 'number')
			return String(value)
		const [only, ...others] = value instanceof Fallbacks ? value.values : []
		// Part of a longer value, so no property completes its last one.
		if (only instanceof Chain && others.length === 0)
			return only.text((last) =>
				typeof last === 'string'
					? last
					: refuse(
							`Write ${last} with its unit: inside a template a number is not completed.`,
						),
			)
		return locate(scope.module.file, node, () =>
			refuse(
				`Expected a string or a number in a template, got ${kind(value)}.`,
			),
		)
	}

	#identifier(name: string, scope: Scope): unknown {
		if (scope.locals?.has(name)) {
			const value = scope.locals.get(name)
			return value === NOT_YET
				? refuse(`\`${name}\` is read before it is declared.`)
				: value
		}
		if (scope.unknown?.has(name))
			return refuse(
				`\`${name}\` is a parameter; it can only be a property's value.`,
			)
		if (name === 'undefined' && !scope.module.bindings.has(name))
			return undefined
		return this.#use(this.binding(scope.module, name))
	}

	#object(
		node: Extract<Node, { type: 'ObjectExpression' }>,
		scope: Scope,
	): unknown {
		const out: Record<string, unknown> = {}
		for (const member of node.properties) {
			if (member.type === 'SpreadElement') {
				const inner = this.expression(member.argument, scope)
				if (inner === null || inner === undefined || inner === false) continue
				locate(scope.module.file, member, () =>
					Object.assign(out, spreadable(inner)),
				)
			} else out[this.key(member, scope)] = this.expression(member.value, scope)
		}
		return out
	}

	key(member: Extract<Node, { type: 'Property' }>, scope: Scope): string {
		if (member.kind !== 'init' || member.method)
			return locate(scope.module.file, member, () =>
				refuse('Only plain properties are supported.'),
			)
		if (!member.computed) {
			if (member.key.type === 'Identifier') return safeKey(member.key.name)
			if (member.key.type === 'Literal')
				return safeKey(String(member.key.value))
		}
		return safeKey(this.#text(member.key, scope))
	}

	#member(
		node: Extract<Node, { type: 'MemberExpression' }>,
		scope: Scope,
	): unknown {
		const api = apiOf(node, scope)
		if (api) return refuse(`stylex.${api} is used as a value; call it.`)
		const object = this.expression(node.object, scope)
		if (node.property.type === 'PrivateIdentifier')
			return refuse('Private names are not values.')
		const key =
			!node.computed && node.property.type === 'Identifier'
				? node.property.name
				: this.#text(node.property, scope)
		return this.#property(object, key)
	}

	#property(object: unknown, key: string): unknown {
		if (object instanceof Namespace) return this.#exported(object.module, key)
		if (object instanceof VarGroup) {
			if (key === '__varGroupHash__') return object.className
			const name = object.vars.get(key)
			if (!name) return refuse(`These variables do not define \`${key}\`.`)
			const type = object.types.get(key)
			if (type) this.#needs.types.set(name, type)
			return `var(${name})`
		}
		if (object instanceof Styles)
			return object.entries.get(key) ?? missingStyle(key)
		if (typeof object === 'string' || Array.isArray(object)) {
			if (key === 'length') return object.length
			const item: unknown = /^(?:0|[1-9]\d*)$/.test(key)
				? object[Number(key)]
				: undefined
			return (
				item ??
				refuse(
					`\`.${key}\` of ${kind(object)} cannot be evaluated when compiling.`,
				)
			)
		}
		if (isPlain(object)) {
			if (Object.hasOwn(object, key)) return object[key]
			// Reading a missing key is `undefined` in JavaScript, and a typo in a style.
			return refuse(
				`There is no \`${key}\` here (${Object.keys(object).slice(0, 8).join(', ')}).`,
			)
		}
		return refuse(`Cannot read \`${key}\` of ${kind(object)}.`)
	}

	#call(
		node: Extract<Node, { type: 'CallExpression' }>,
		scope: Scope,
		name?: string,
	): unknown {
		const api = apiOf(node.callee, scope)
		const args = () =>
			node.arguments.map((arg) =>
				arg.type === 'SpreadElement'
					? refuse('Spread arguments cannot be evaluated when compiling.')
					: this.expression(arg, scope),
			)
		if (api) {
			const most = ARITY[api] ?? (api.includes('.') ? 1 : undefined)
			if (most !== undefined && node.arguments.length > most)
				return refuse(
					`stylex.${api} takes ${most || 'no'} argument${most > 1 ? 's' : ''}.`,
				)
			return this.#api(api, node, args, scope, name)
		}
		const method = unwrap(node.callee)
		if (
			method.type === 'MemberExpression' &&
			!method.computed &&
			method.property.type === 'Identifier' &&
			(isGlobalArray(method.object, scope) ||
				PURE_METHODS.has(method.property.name))
		) {
			if (isGlobalArray(method.object, scope)) {
				const [source, fn] = args()
				if (
					method.property.name !== 'from' ||
					!isPlain(source) ||
					Object.keys(source).join() !== 'length' ||
					typeof source['length'] !== 'number' ||
					!(fn === undefined || fn instanceof Fn)
				)
					return refuse(
						'Of Array, only Array.from({ length }, fn) can be evaluated when compiling.',
					)
				return Array.from({ length: source['length'] }, (_, i) =>
					fn instanceof Fn ? this.#run(fn, [undefined, i]) : undefined,
				)
			}
			return this.#method(
				this.expression(method.object, scope),
				method.property.name,
				args(),
			)
		}
		const callee = this.expression(node.callee, scope)
		if (!(callee instanceof Fn))
			return refuse('Only functions declared in the program can be called.')
		return this.#run(callee, args())
	}

	#method(object: unknown, name: string, args: unknown[]): unknown {
		const [first, second] = args
		const index = (v: unknown): v is number | undefined =>
			v === undefined || typeof v === 'number'
		if (name === 'map' && Array.isArray(object) && first instanceof Fn)
			return object.map((item: unknown, i) =>
				this.#run(first, [item, i, object]),
			)
		if (name === 'join' && Array.isArray(object) && typeof first === 'string') {
			if (object.every((v) => typeof v === 'string' || typeof v === 'number'))
				return object.join(first)
		}
		if (name === 'slice' && index(first) && index(second)) {
			if (typeof object === 'string' || Array.isArray(object))
				return object.slice(first, second)
		}
		return refuse(
			`\`.${name}()\` of ${kind(object)} cannot be evaluated when compiling.`,
		)
	}

	#run(fn: Fn, args: unknown[]): unknown {
		const locals = new Map(fn.scope.locals)
		const scope: Scope = { ...fn.scope, locals }
		const params = fn.params.map((param) => {
			const target = param.type === 'AssignmentPattern' ? param.left : param
			if (target.type !== 'Identifier')
				return refuse('Only plain parameters can be evaluated when compiling.')
			locals.set(target.name, NOT_YET)
			return {
				name: target.name,
				standard: param.type === 'AssignmentPattern' ? param.right : undefined,
			}
		})
		// A default sees the parameters before it and no later one.
		for (const [i, { name, standard }] of params.entries())
			locals.set(
				name,
				args[i] === undefined && standard
					? this.expression(standard, scope)
					: args[i],
			)
		if (fn.body.type !== 'BlockStatement')
			return this.expression(fn.body, scope)
		const { body } = fn.body
		// All of it first: what stands after the return can still declare a name the rest reads.
		for (const [i, { type }] of body.entries())
			if (
				type !== 'VariableDeclaration' &&
				(type !== 'ReturnStatement' || i !== body.length - 1)
			)
				return refuse(ONLY_CONSTANTS)
		// A scope of its own: a function in a default does not see the body's names.
		const own = new Map(locals)
		const inner: Scope = { ...scope, locals: own }
		for (const statement of body)
			if (statement.type === 'VariableDeclaration')
				for (const d of statement.declarations)
					for (const name of patternNames(d.id)) own.set(name, NOT_YET)
		for (const statement of body) {
			if (statement.type === 'ReturnStatement')
				return statement.argument
					? this.expression(statement.argument, inner)
					: undefined
			if (
				statement.type !== 'VariableDeclaration' ||
				statement.kind !== 'const'
			)
				return refuse(ONLY_CONSTANTS)
			for (const d of statement.declarations) {
				if (d.id.type !== 'Identifier' || !d.init)
					return refuse('Destructuring cannot be evaluated.')
				own.set(d.id.name, this.expression(d.init, inner))
			}
		}
		return undefined
	}

	#api(
		api: string,
		node: Extract<Node, { type: 'CallExpression' }>,
		args: () => unknown[],
		scope: Scope,
		name: string | undefined,
	): unknown {
		const named = () => {
			if (!name || scope.locals)
				return refuse(
					`stylex.${api} must initialise a top-level \`const\`; its name comes from it.`,
				)
			return `${this.program.fileId(scope.module.file)}//${name}`
		}
		const [group, member] = api.split('.')
		if (group === 'when' && member) {
			if (!isRelation(member)) return refuse(`stylex.${api} does not exist.`)
			const [state, marker] = args()
			if (typeof state !== 'string')
				return refuse(`stylex.${api} takes a state such as ':hover'.`)
			if (marker !== undefined && !(marker instanceof Marker))
				return refuse(
					`stylex.${api} takes a marker from stylex.defineMarker() second.`,
				)
			return when(member, state, marker?.className ?? DEFAULT_MARKER.className)
		}
		if (group === 'types' && member) return typed(member, args()[0])
		switch (api) {
			case 'create':
				return this.#create(node, scope)
			case 'defineVars': {
				const raw = args()[0]
				const vars = defineVars(
					named(),
					isPlain(raw) ? callThunks(raw, (f) => this.#run(f, [])) : raw,
					this.program,
				)
				for (const rule of vars.rules) this.#emit(rule)
				return vars
			}
			case 'defineConsts': {
				const [raw] = args()
				if (!isPlain(raw)) return refuse('stylex.defineConsts takes an object.')
				// The running program gets a copy too, frozen, so it cannot differ from this one.
				return declared(raw)
			}
			case 'createTheme': {
				const [base, raw] = args()
				const className = createTheme(base, raw, this.#emit)
				return new Theme(
					className,
					base instanceof VarGroup ? base.className : '',
				)
			}
			case 'defineMarker':
				return new Marker(`x${hash(named())}`)
			case 'defaultMarker':
				return DEFAULT_MARKER
			case 'keyframes':
				return keyframes(args()[0], this.#needs.types, this.#emit)
			case 'positionTry':
				return positionTry(args()[0], this.#needs.types, this.#emit)
			case 'viewTransitionClass':
				return viewTransitionClass(args()[0], this.#needs.types, this.#emit)
			case 'firstThatWorks': {
				const values = args().map((v) =>
					typeof v === 'string' || typeof v === 'number'
						? v
						: refuse(
								`stylex.firstThatWorks takes strings and numbers, got ${kind(v)}.`,
							),
				)
				const chosen = firstThatWorks(values)
				const [only] = chosen
				return chosen.length === 1 && !(only instanceof Chain)
					? only
					: new Fallbacks(chosen)
			}
			case 'props':
				return refuse('stylex.props() is not a style value.')
			default:
				return refuse(`stylex.${api} does not exist.`)
		}
	}

	#create(
		node: Extract<Node, { type: 'CallExpression' }>,
		scope: Scope,
	): Styles {
		const argument = node.arguments[0] && unwrap(node.arguments[0])
		if (argument?.type !== 'ObjectExpression')
			return refuse('stylex.create takes an object literal of styles.')
		const out = new Map<string, Style | DynamicStyle>()
		for (const member of argument.properties) {
			if (member.type === 'SpreadElement') {
				locate(scope.module.file, member, () =>
					refuse('stylex.create cannot spread styles; name each one.'),
				)
				continue
			}
			const key = this.key(member, scope)
			const value = unwrap(member.value)
			locate(scope.module.file, value, () => {
				out.set(
					key,
					value.type === 'ArrowFunctionExpression'
						? this.#dynamic(value, scope)
						: compileStyle(
								asStyle(this.expression(value, scope)),
								this.#needs.types,
								this.#emit,
							),
				)
			})
		}
		return new Styles(out)
	}

	#dynamic(
		fn: Extract<Node, { type: 'ArrowFunctionExpression' }>,
		scope: Scope,
	): DynamicStyle {
		if (fn.async) return refuse('A dynamic style cannot be async.')
		const params = new Set<string>()
		for (const param of fn.params) {
			if (param.type !== 'Identifier')
				return refuse('A dynamic style takes plain parameters.')
			params.add(param.name)
		}
		const body = unwrap(fn.body)
		if (body.type !== 'ObjectExpression')
			return refuse(
				'A dynamic style returns an object literal: (x) => ({ … }).',
			)
		const expressions: Node[] = []
		const inner: Scope = { ...scope, unknown: params }
		const raw = this.#dynamicObject(body, inner, params, expressions)
		return {
			style: compileStyle(raw, this.#needs.types, this.#emit),
			fn,
			expressions,
		}
	}

	#dynamicObject(
		node: Extract<Node, { type: 'ObjectExpression' }>,
		scope: Scope,
		params: ReadonlySet<string>,
		expressions: Node[],
	): RawStyle {
		const out: Record<string, unknown> = {}
		for (const member of node.properties) {
			if (member.type === 'SpreadElement') {
				Object.assign(out, spreadable(this.expression(member.argument, scope)))
				continue
			}
			const key = this.key(member, scope)
			const value = unwrap(member.value)
			if (!mentions(value, params)) out[key] = this.expression(value, scope)
			else if (value.type === 'ObjectExpression')
				out[key] = this.#dynamicObject(value, scope, params, expressions)
			else {
				locate(scope.module.file, value, () => refuseApi(scope.module, value))
				out[key] = new Dynamic(expressions.push(value) - 1)
			}
		}
		return asStyle(out)
	}
}

const DEFAULT_MARKER = new Marker('x-default-marker')

/** How many arguments a call takes; the build stops at one it would drop. */
const ARITY: Record<string, number> = {
	create: 1,
	defineVars: 1,
	defineConsts: 1,
	createTheme: 2,
	defineMarker: 0,
	defaultMarker: 0,
	keyframes: 1,
	positionTry: 1,
	viewTransitionClass: 1,
	'when.ancestor': 2,
	'when.descendant': 2,
	'when.anySibling': 2,
	'when.siblingBefore': 2,
	'when.siblingAfter': 2,
}

/** The StyleX function a callee names, unless a local of the same name hides it. */
function apiOf(callee: Node, scope: Scope): string | undefined {
	const root = rootName(callee)
	return root && (scope.locals?.has(root) || scope.unknown?.has(root))
		? undefined
		: apiName(scope.module, callee)
}

/** Another module's object may be changed before this one freezes it, or by a module without StyleX. */
export function refuseForeign(module: Module, { frozen }: Evaluated): void {
	for (const { module: from, name } of frozen.values())
		if (from !== module)
			refuse(
				`\`${name}\` of ${from.file} is an object, which code can change. Export it from \`stylex.defineConsts()\`.`,
			)
}

const isMutable = (value: unknown): value is object =>
	(Array.isArray(value) || isPlain(value)) && !isDeclared(value)

const refuseHeld = (name: string, local: string): never =>
	refuse(
		`\`${name}\` keeps \`${local}\`, which code can change where no style sees it. Declare \`${local}\` as a constant at the top level.`,
	)

const constants = new WeakSet<object>()

/** What `stylex.defineConsts` returned, or a part of it. */
export const isDeclared = (value: unknown): value is object =>
	typeof value === 'object' && value !== null && constants.has(value)

function declared<T>(value: T): T
function declared(value: unknown): unknown {
	const copy = Array.isArray(value)
		? value.map(declared)
		: isPlain(value)
			? Object.fromEntries(
					Object.entries(value).map(([key, inner]) => [key, declared(inner)]),
				)
			: undefined
	if (!copy) return value
	constants.add(copy)
	return copy
}

const missingStyle = (key: string): never => {
	throw new MissingStyle(`These styles do not define \`${key}\`.`)
}

const safeKey = (key: string): string =>
	key === '__proto__' ? refuse('`__proto__` is not a key.') : key

const PURE_METHODS = new Set(['join', 'map', 'slice'])

function isGlobalArray(node: Node, scope: Scope): boolean {
	return (
		node.type === 'Identifier' &&
		node.name === 'Array' &&
		!scope.locals?.has('Array') &&
		!scope.module.bindings.has('Array')
	)
}

function callThunks(
	raw: Record<string, unknown>,
	call: (fn: Fn) => unknown,
): Record<string, unknown> {
	return Object.fromEntries(
		Object.entries(raw).map(([key, value]) => [
			key,
			value instanceof Fn
				? call(value)
				: isPlain(value)
					? callThunks(value, call)
					: value,
		]),
	)
}

/** A run-time expression is copied as written, so a StyleX call inside it would never compile. */
function refuseApi(module: Module, node: Node): void {
	if (node.type === 'CallExpression') {
		const api = apiName(module, node.callee)
		if (api)
			refuse(`stylex.${api}() cannot depend on a parameter of a dynamic style.`)
	}
	eachChild(node, (child) => refuseApi(module, child))
}

/** Whether an expression reads one of `names`. */
export function mentions(node: Node, names: ReadonlySet<string>): boolean {
	if (node.type === 'Identifier') return names.has(node.name)
	if (node.type === 'MemberExpression' && !node.computed)
		return mentions(node.object, names)
	if (node.type === 'Property' && !node.computed)
		return mentions(node.value, names)
	let found = false
	eachChild(node, (child) => {
		found ||= mentions(child, names)
	})
	return found
}

export function isPlain(value: unknown): value is Record<string, unknown> {
	return (
		typeof value === 'object' &&
		value !== null &&
		Object.getPrototypeOf(value) === Object.prototype
	)
}

function spreadable(value: unknown): Record<string, unknown> {
	return isPlain(value)
		? value
		: refuse(`Cannot spread ${kind(value)} into a style.`)
}

function asStyle(value: unknown): RawStyle {
	const check = (inner: unknown): void => {
		if (
			inner instanceof Fallbacks ||
			inner instanceof Dynamic ||
			typeof inner !== 'object' ||
			inner === null
		) {
			if (typeof inner === 'function')
				refuse('A function is not a style value.')
			return
		}
		if (Array.isArray(inner))
			refuse('Use stylex.firstThatWorks() for fallbacks, not an array.')
		if (!isPlain(inner)) refuse(`${kind(inner)} is not a style value.`)
		for (const next of Object.values(inner)) check(next)
	}
	check(value)
	// oxlint-disable-next-line typescript/no-unsafe-type-assertion -- checked above; compileStyle refuses the rest by key
	return isPlain(value)
		? (value as RawStyle)
		: refuse(`A style must be an object, got ${kind(value)}.`)
}

function kind(value: unknown): string {
	if (value === null) return 'null'
	if (Array.isArray(value)) return 'an array'
	if (value instanceof VarGroup) return 'a group of variables'
	if (value instanceof Styles || value instanceof Map) return 'compiled styles'
	if (value instanceof Fn) return 'a function'
	if (value instanceof Marker) return 'a marker'
	if (value instanceof Theme) return 'a theme'
	if (value instanceof Typed) return 'a typed value'
	if (value instanceof Fallbacks) return 'a list of fallbacks'
	return typeof value === 'object'
		? 'an object'
		: `${typeof value} \`${String(value)}\``
}

function binary(operator: string, a: unknown, b: unknown): unknown {
	const isPrimitive = (v: unknown) =>
		typeof v === 'string' || typeof v === 'number'
	if (operator === '===' || operator === '!==')
		return (a === b) === (operator === '===')
	if (operator === '+' && isPrimitive(a) && isPrimitive(b))
		return typeof a === 'number' && typeof b === 'number'
			? a + b
			: `${String(a)}${String(b)}`
	if (typeof a === 'number' && typeof b === 'number')
		switch (operator) {
			case '-':
				return a - b
			case '*':
				return a * b
			case '/':
				return a / b
			case '%':
				return a % b
			case '**':
				return a ** b
			case '<':
				return a < b
			case '>':
				return a > b
			case '<=':
				return a <= b
			case '>=':
				return a >= b
			default:
		}
	return refuse(
		`\`${kind(a)} ${operator} ${kind(b)}\` cannot be evaluated when compiling.`,
	)
}
