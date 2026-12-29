import assert from 'node:assert/strict';
import { test } from 'node:test';
import { outlineOf } from '../src/services/sandbox/outline.ts';

const lines = (outline: string) => outline.split('\n').filter((line) => /^\d+→/.test(line));

test('a TypeScript file outlines as its declarations, methods and tests, with the line numbers read gives them', () => {
	const source = [
		"import { x } from './x.ts';",
		'',
		'const LIMIT = 4;',
		'export type Shape = { a: number };',
		'export async function load(id: string): Promise<Shape> {',
		'	const inner = 1;',
		'	if (inner) {',
		'		return { a: inner };',
		'	}',
		'	return { a: 0 };',
		'}',
		'export class Store {',
		'	private items = new Map<string, number>();',
		'	get(key: string): number | undefined {',
		'		return this.items.get(key);',
		'	}',
		'	async save(key: string, value: number) {',
		'		for (const item of this.items) {',
		'		}',
		'	}',
		'}',
		"describe('store', () => {",
		"	it('saves', () => {});",
		'});',
	].join('\n');
	assert.deepEqual(lines(outlineOf(source, 'src/store.ts')), [
		'3→const LIMIT = 4;',
		'4→export type Shape = { a: number };',
		'5→export async function load(id: string): Promise<Shape> {',
		'12→export class Store {',
		'14→	get(key: string): number | undefined {',
		'17→	async save(key: string, value: number) {',
		"22→describe('store', () => {",
		"23→	it('saves', () => {});",
	]);
	assert.match(outlineOf(source, 'src/store.ts'), /\(outline of 24 lines; read the parts you need with offset and limit\)$/);
});

test('Python, Go and Rust outline by the same rule, with no parser for any of them', () => {
	assert.deepEqual(lines(outlineOf(['import os', '', 'class Api:', '    def get(self, id):', '        if id:', '            return id', '', 'async def main():', '    pass'].join('\n'), 'api.py')), [
		'3→class Api:',
		'4→    def get(self, id):',
		'8→async def main():',
	]);
	assert.deepEqual(lines(outlineOf(['package web', '', 'type Server struct {', '\tport int', '}', '', 'func (s *Server) Start() error {', '\treturn nil', '}'].join('\n'), 'server.go')), [
		'1→package web',
		'3→type Server struct {',
		'7→func (s *Server) Start() error {',
	]);
	assert.deepEqual(lines(outlineOf(['use std::io;', '', 'pub struct Parser {', '    pos: usize,', '}', '', 'impl Parser {', '    pub fn new() -> Self {', '        Self { pos: 0 }', '    }', '}'].join('\n'), 'parse.rs')), [
		'3→pub struct Parser {',
		'7→impl Parser {',
		'8→    pub fn new() -> Self {',
	]);
});

test('Markdown outlines as its headings outside code blocks, and data files as their top-level keys', () => {
	assert.deepEqual(lines(outlineOf(['# Title', 'text', '```sh', '# not a heading', '```', '## Part', '### Sub'].join('\n'), 'README.md')), ['1→# Title', '6→## Part', '7→### Sub']);
	assert.deepEqual(lines(outlineOf(['name: ci', 'on:', '  push:', 'jobs:', '  check:', '    runs-on: ubuntu'].join('\n'), '.github/workflows/ci.yml')), ['1→name: ci', '2→on:', '4→jobs:']);
	assert.match(outlineOf('just\nsome\nwords', 'notes.txt'), /^\(no declarations, headings or keys found in its 3 lines/);
});
