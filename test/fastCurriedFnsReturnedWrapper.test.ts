import * as fs from 'fs';
import * as path from 'path';
import ts from 'typescript';
import { createFunctionInlineTransformer } from '../src/transforms/inlineWrappedFunctions';

/**
 * Regression test for https://github.com/mdgriffith/elm-optimize-level-2/issues/118
 * ("'x is not a function' Errors caused by fastCurriedFns").
 *
 * `createFunctionInlineTransformer` splits a top-level value that is the result
 * of calling a function which returns an `F<n>(...)` wrapper:
 *
 *   var f = g(a);            // g = function (a) { return F2(...) }
 *   var f_fn = f.f;          // <- raw function pulled out of the wrapper
 *
 * Elm's own `F2` stores the raw function at `.f`. The `fastCurriedFns`
 * replacement `F2` stores it at `.a2` instead (and has no `.f`), so the
 * transformer must emit `f.a2` when `arityBasedFunctionNames` is true.
 * It did so only for values built through a partial application and not for
 * values built by a direct call, leaving `f_fn` undefined, so every inlined
 * call site `f_fn(x, y)` threw "f_fn is not a function".
 */

// The real fastCurriedFns replacements (F2, F4, A2, A4): the raw function is
// only available at `.a<arity>`, there is no `.f`.
const fastCurriedFnsRuntime = ['F2', 'F4', 'A2', 'A4']
  .map((name) =>
    fs.readFileSync(
      path.join(
        __dirname,
        '../src/replacements/faster-function-wrappers',
        `${name}.js`
      ),
      'utf8'
    )
  )
  .join('\n');

// Elm's real wrappers: raw function at `.f`, arity at `.a`.
const elmRuntime = `
  function F(arity, fun, wrapper) { wrapper.a = arity; wrapper.f = fun; return wrapper; }
  function F2(fun) {
    return F(2, fun, function(a) { return function(b) { return fun(a, b); }; });
  }
  function A2(fun, a, b) {
    return fun.a === 2 ? fun.f(a, b) : fun(a)(b);
  }
`;

function transform(code: string, arityBasedFunctionNames: boolean): string {
  const source = ts.createSourceFile('elm.js', code, ts.ScriptTarget.ES2018);
  const printer = ts.createPrinter();
  const { transformed } = ts.transform(source, [
    createFunctionInlineTransformer(
      false,
      arityBasedFunctionNames,
      'for tests'
    ),
  ]);
  return printer.printFile(transformed[0]);
}

function run(runtime: string, code: string): unknown {
  return new Function(runtime + '\n' + code)();
}

// Mirrors `compareVersions = tieBreakWith a b` from issue #118: a 2-argument
// function whose body returns an F2, called with all of its own arguments.
const directCallCode = `
  var tieBreakWith = F2(function (primary, secondary) {
    return F2(function (x, y) {
      var r = A2(primary, x, y);
      return r !== 0 ? r : A2(secondary, x, y);
    });
  });
  var byFirst = F2(function (x, y) { return x[0] - y[0]; });
  var bySecond = F2(function (x, y) { return x[1] - y[1]; });
  var compareBoth = A2(tieBreakWith, byFirst, bySecond);
  return A2(compareBoth, [1, 2], [1, 3]);
`;

// Mirrors `Csv.Decode.string = fromString Ok` from elm-csv: a 1-argument
// function returning an F4, called with its single argument.
const singleArgCallCode = `
  var fromString = function (convert) {
    return F4(function (a, b, c, d) { return convert(a + b + c + d); });
  };
  var asNumber = fromString(function (n) { return n * 2; });
  return A4(asNumber, 1, 2, 3, 4);
`;

describe('issue #118: value built by calling a function that returns an F<n>', () => {
  test('fastCurriedFns: direct A2 call reads the raw function from .a2, not .f', () => {
    const output = transform(directCallCode, true);
    expect(output).toContain('compareBoth_fn = compareBoth.a2');
    expect(output).not.toContain('compareBoth.f');
  });

  test('fastCurriedFns: single-argument call reads the raw function from .a4, not .f', () => {
    const output = transform(singleArgCallCode, true);
    expect(output).toContain('asNumber_fn = asNumber.a4');
    expect(output).not.toContain('asNumber.f');
  });

  test('fastCurriedFns: transformed code runs and gives the same result as the original', () => {
    for (const code of [directCallCode, singleArgCallCode]) {
      const expected = run(fastCurriedFnsRuntime, code);
      const actual = run(fastCurriedFnsRuntime, transform(code, true));
      expect(actual).toBe(expected);
    }
  });

  test('without fastCurriedFns, the raw function is still read from .f', () => {
    const output = transform(directCallCode, false);
    expect(output).toContain('compareBoth_fn = compareBoth.f');
    expect(run(elmRuntime, transform(directCallCode, false))).toBe(
      run(elmRuntime, directCallCode)
    );
  });
});
