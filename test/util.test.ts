import { describe, it, expect } from 'vitest'
import {
  posixClean,
  posixJoin,
  posixDir,
  posixExt,
  resolvePath,
  splitHrefAnchor,
  anchorKey,
  mediaTypeFromHref,
  isExternalHref,
} from '../src/util'

describe('posixClean', () => {
  it.each([
    ['', '.'],
    ['.', '.'],
    ['a/b/c', 'a/b/c'],
    ['a//b', 'a/b'],
    ['a/./b', 'a/b'],
    ['a/b/../c', 'a/c'],
    ['../a', '../a'],
    ['a/../../b', '../b'],
    ['/a/../../b', '/b'],
    ['/a/b/', '/a/b'],
    ['./a', 'a'],
  ])('%s -> %s', (input, want) => {
    expect(posixClean(input)).toBe(want)
  })
})

describe('posixJoin / posixDir / posixExt', () => {
  it('joins and cleans', () => {
    expect(posixJoin('a', 'b', 'c')).toBe('a/b/c')
    expect(posixJoin('a', '', 'c')).toBe('a/c')
    expect(posixJoin('a/b', '../c')).toBe('a/c')
    expect(posixJoin()).toBe('')
  })

  it('dirname', () => {
    expect(posixDir('a/b/c.xhtml')).toBe('a/b')
    expect(posixDir('c.xhtml')).toBe('.')
    expect(posixDir('/a')).toBe('/')
  })

  it('extension', () => {
    expect(posixExt('a/b.xhtml')).toBe('.xhtml')
    expect(posixExt('a.b/c')).toBe('')
    expect(posixExt('noext')).toBe('')
  })
})

describe('resolvePath', () => {
  it.each([
    ['OEBPS', 'ch1.xhtml', 'OEBPS/ch1.xhtml'],
    ['OEBPS', '../images/x.png', 'images/x.png'],
    ['OEBPS', 'ch1.xhtml#frag', 'OEBPS/ch1.xhtml#frag'],
    ['', 'ch1.xhtml', 'ch1.xhtml'],
    ['.', 'ch1.xhtml', 'ch1.xhtml'],
    ['OEBPS', '#frag', 'OEBPS#frag'],
    ['OEBPS', '/abs.xhtml', 'abs.xhtml'],
    ['OEBPS', 'http://x.test/a', 'http://x.test/a'],
    ['OEBPS', 'data:image/png;base64,xx', 'data:image/png;base64,xx'],
    ['OEBPS', 'mailto:a@b.c', 'mailto:a@b.c'],
    ['OEBPS', '', ''],
  ])('base=%s href=%s -> %s', (base, href, want) => {
    expect(resolvePath(base, href)).toBe(want)
  })
})

describe('href helpers', () => {
  it('splits anchors', () => {
    expect(splitHrefAnchor('a.xhtml#x')).toEqual(['a.xhtml', 'x'])
    expect(splitHrefAnchor('a.xhtml')).toEqual(['a.xhtml', ''])
    expect(splitHrefAnchor('#x')).toEqual(['', 'x'])
  })

  it('builds anchor keys', () => {
    expect(anchorKey('a.xhtml', 'x')).toBe('a.xhtml#x')
    expect(anchorKey('', 'x')).toBe('#x')
  })

  it('maps content types', () => {
    expect(mediaTypeFromHref('img/cover.JPG')).toBe('image/jpeg')
    expect(mediaTypeFromHref('ch1.xhtml')).toBe('application/xhtml+xml')
    expect(mediaTypeFromHref('style.css')).toBe('text/css')
    expect(mediaTypeFromHref('unknown.bin')).toBe('')
  })
})

// R3 decision 10 (R2 finding 5): the supported internal/external test.
describe('isExternalHref', () => {
  it.each([
    ['https://x.test/a', true],
    ['http://x.test', true],
    ['data:image/png;base64,xx', true],
    ['mailto:a@b.c', true],
    ['tel:+123', true],
    ['//cdn.x.test/a.png', true],
    ['images/cover.jpg', false],
    ['../images/a.png', false],
    ['ch1.xhtml#note-3', false],
    ['10:30.xhtml', false], // digit-led colon segment is not a scheme
    // what a browser skips, before it runs the script
    ['java\nscript:alert(1)', true],
    ['java\t\rscript:alert(1)', true],
    [' javascript:alert(1)', true],
    ['\x01javascript:alert(1)', true],
    ['/\n/x.test/a.png', true],
    ['ch\n1.xhtml', false],
    ['', false],
  ])('%s -> %s', (href, want) => {
    expect(isExternalHref(href)).toBe(want)
  })
})
