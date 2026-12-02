import { describe, expect, it } from 'vitest';
import { readElementAttributes, setLiteralAttribute } from './jsx-attributes.js';

describe('literal attribute edits', () => {
  const source = '# Title\n\n{/* keep me */}\n<Arrow id="arrow" />\n\n<Text id="note" style={{ color: "red" }}>Hi {1 + 1}</Text>\n';

  it('adds an attribute after the last one and leaves every other byte alone', () => {
    const updated = setLiteralAttribute(source, 'arrow', 'head', 'both');
    expect(updated).toBe(source.replace('<Arrow id="arrow" />', '<Arrow id="arrow" head="both" />'));
  });

  it('replaces an existing literal, including single-quoted and bare boolean attributes', () => {
    expect(setLiteralAttribute('<Arrow id="a" head=\'start\' />\n', 'a', 'head', 'none')).toBe('<Arrow id="a" head="none" />\n');
    expect(setLiteralAttribute('<Arrow id="a" head />\n', 'a', 'head', 'end')).toBe('<Arrow id="a" head="end" />\n');
    expect(setLiteralAttribute('<Arrow head="end" id="a" />\n', 'a', 'head', 'both')).toBe('<Arrow head="both" id="a" />\n');
  });

  it('removes an attribute with its separating whitespace, also on its own line', () => {
    expect(setLiteralAttribute('<Arrow id="a" head="both" />\n', 'a', 'head', null)).toBe('<Arrow id="a" />\n');
    expect(setLiteralAttribute('<Arrow\n  id="a"\n  head="both"\n  aria-label="Go"\n/>\n', 'a', 'head', null))
      .toBe('<Arrow\n  id="a"\n  aria-label="Go"\n/>\n');
    expect(setLiteralAttribute(source, 'arrow', 'head', null)).toBe(source);
  });

  it('finds objects by data-object-id, inside other elements and after a byte order mark', () => {
    const nested = '\uFEFF<Callout id="box">\n  <Line data-object-id="inner" />\n</Callout>\n';
    expect(setLiteralAttribute(nested, 'inner', 'head', 'end')).toBe('\uFEFF<Callout id="box">\n  <Line data-object-id="inner" head="end" />\n</Callout>\n');
  });

  it('refuses expressions, spread props and protected attributes', () => {
    expect(() => setLiteralAttribute('<Arrow id="a" head={dir} />\n', 'a', 'head', 'end')).toThrow(/expression/);
    expect(() => setLiteralAttribute('<Arrow id="a" {...props} />\n', 'a', 'head', 'end')).toThrow(/spreads/);
    expect(() => setLiteralAttribute(source, 'arrow', 'id', 'other')).toThrow(/cannot be changed/);
    expect(() => setLiteralAttribute(source, 'note', 'style', 'color: red')).toThrow(/cannot be changed/);
    expect(() => setLiteralAttribute(source, 'arrow', 'onClick', 'alert(1)')).toThrow(/cannot be changed/);
    expect(() => setLiteralAttribute(source, 'arrow', 'bad name', 'x')).toThrow(/attribute name/);
  });

  it('refuses values that cannot be written as a JSX string literal', () => {
    for (const value of ['say "hi"', 'a &amp; b', 'two\nlines', 'x'.repeat(501)]) {
      expect(() => setLiteralAttribute(source, 'arrow', 'aria-label', value)).toThrow();
    }
    expect(setLiteralAttribute(source, 'arrow', 'aria-label', 'Curly {braces} and <angles>'))
      .toContain('<Arrow id="arrow" aria-label="Curly {braces} and <angles>" />');
  });

  it('refuses missing and repeated objects', () => {
    expect(() => setLiteralAttribute(source, 'missing', 'head', 'end')).toThrow(/not found/);
    expect(() => setLiteralAttribute('<Line id="a" />\n\n<Line id="a" />\n', 'a', 'head', 'end')).toThrow(/not unique/);
    expect(() => setLiteralAttribute('<Line id="a" head="end" head="start" />\n', 'a', 'head', 'both')).toThrow(/more than once/);
  });

  it('reads literal attributes and names expression attributes', () => {
    expect(readElementAttributes(source, 'note')).toEqual({ name: 'Text', literal: { id: 'note' }, expressions: ['style'], spread: false });
    expect(readElementAttributes('<Line id="a" hidden head="end" />', 'a').literal).toEqual({ id: 'a', hidden: true, head: 'end' });
  });
});
