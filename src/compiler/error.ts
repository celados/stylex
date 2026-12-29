import type { Node } from 'oxc-parser'

/** Input the compiler refuses. `offset` points into the authored file when known. */
export class StylexError extends Error {
	override name = 'StylexError'
	file: string | undefined
	offset: number | undefined

	at(file: string, node: Pick<Node, 'start'>): this {
		// The innermost position is the useful one; outer frames must not replace it.
		if (this.file === undefined) {
			this.file = file
			this.offset = node.start
		}
		return this
	}
}

/** Runs `run`, giving any StylexError without a position the one of `node`. */
export function locate<T>(
	file: string,
	node: Pick<Node, 'start'>,
	run: () => T,
): T {
	try {
		return run()
	} catch (error) {
		if (error instanceof StylexError) error.at(file, node)
		throw error
	}
}

/** A style read from styles that do not have it: always a mistake, never a run-time choice. */
export class MissingStyle extends StylexError {}
