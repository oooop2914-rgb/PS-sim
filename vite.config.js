import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'
import obfuscator from 'vite-plugin-javascript-obfuscator'

// Obfuscation ringan, hanya kode aplikasi (src/), bukan node_modules.
// Dampak: bundle +10-30%, parse awal sedikit lebih lambat. Game loop 500 ms tidak terasa.
// Ini hanya memperlambat orang membaca kode. BUKAN pengaman.
export default defineConfig(({ mode }) => ({
  plugins: [
    react(),
    mode === 'production' &&
      obfuscator({
        apply: 'build',
        include: [/src\/.*\.(js|jsx)$/],
        exclude: [/node_modules/],
        options: {
          compact: true,
          stringArray: true,
          stringArrayThreshold: 0.5,
          rotateStringArray: true,
          controlFlowFlattening: false,
          deadCodeInjection: false,
          selfDefending: false,
          debugProtection: false,
          disableConsoleOutput: true,
          renameGlobals: false,
          sourceMap: false,
        },
      }),
  ].filter(Boolean),
  build: { sourcemap: false, minify: 'esbuild', target: 'es2020' },
}))
