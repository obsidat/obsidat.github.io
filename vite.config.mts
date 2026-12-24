import { defineConfig } from 'vite';
import path from 'path';
import builtins from 'builtin-modules';

export default defineConfig(({ mode }) => ({
    build: {
        lib: {
            entry: path.resolve(__dirname, 'src/main.ts'),
            formats: ['cjs'],
            fileName: () => 'main.js',
        },
        target: 'es2022',
        minify: mode === 'production',
        sourcemap: mode === 'production' ? false : 'inline',
        emptyOutDir: false,
        outDir: '.',
        rollupOptions: {
            external: [
                'obsidian', 'electron',
                '@codemirror/autocomplete', '@codemirror/collab', '@codemirror/commands',
                '@codemirror/language', '@codemirror/lint', '@codemirror/search',
                '@codemirror/state', '@codemirror/view',
                '@lezer/common', '@lezer/highlight', '@lezer/lr',
                ...builtins,
            ],
        },
    },
}));