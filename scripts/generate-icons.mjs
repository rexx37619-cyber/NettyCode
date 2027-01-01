import { mkdir, readFile, writeFile, copyFile } from 'node:fs/promises'
import { resolve } from 'node:path'
import sharp from 'sharp'
import pngToIco from 'png-to-ico'

const root = resolve(import.meta.dirname, '..')
const source = resolve(root, 'assets/brand/netty-net.svg')
const mono = resolve(root, 'assets/brand/netty-net-mono.svg')
const output = resolve(root, 'build/icons')
await mkdir(output, { recursive: true })

const glowSvg = await readFile(source)
const monoText = await readFile(mono, 'utf8')
const sizes = [16, 24, 32, 48, 64, 128, 256, 512, 1024]
for (const size of sizes) {
  const input =
    size <= 48
      ? Buffer.from(
          monoText
            .replace('<svg ', '<svg color="#D47454" ')
            .replace('var(--eyelet-fill, #2A1A13)', '#2A1A13')
        )
      : glowSvg
  await sharp(input, { density: 512 })
    .resize(size, size)
    .png()
    .toFile(resolve(output, `${size}x${size}.png`))
}
await copyFile(source, resolve(output, 'icon.svg'))
await copyFile(resolve(output, '1024x1024.png'), resolve(output, 'icon.png'))
const ico = await pngToIco(
  [16, 24, 32, 48, 64, 128, 256].map((size) => resolve(output, `${size}x${size}.png`))
)
await writeFile(resolve(output, 'icon.ico'), ico)
console.log(`Generated ${sizes.length} PNGs and icon.ico in ${output}`)