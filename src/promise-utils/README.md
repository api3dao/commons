# Promise utils

> A simple module for a functional and typesafe error handling

## Usage

The API is small and well focused on providing [more concise error handling](#motivation). The main functions of this
module are `go` and `goSync` functions. They accept a function to execute, and additionally `go` accepts an optional
`GoAsyncOptions` object as the second parameter. If the function executes without an error, a success response with the
data is returned, otherwise an error response is returned.

<!-- NOTE: Keep in sync with the "documentation snippets are valid" test -->

```ts
// Imagine an async function for fetching API data
const goFetchData = await go(() => fetchData('users'));
// The "goFetchData" value is either: {success: true, data: ...} or {success: false, error: ...}
if (goFetchData.success) {
  const data = goFetchData.data
  ...
}
```

or:

```ts
// Imagine an async function for fetching API data
// If the fetch data is a non class function returning a promise, you can drop the arrow function
const goFetchData = await go(() => fetchData('users'));
// The "goFetchData" value is either: {success: true, data: ...} or {success: false, error: ...}
if (!goFetchData.success) {
  const error = goFetchData.error
  ...
}
```

and with `GoAsyncOptions`:

```ts
// The `fetchData` function will be retried a maximum of 2 times on error, with each attempt having
// a timeout of 5 seconds and a total timeout 10 seconds (shared among all attempts and delays).
const goFetchData = await go(() => fetchData('users'), { retries: 2, attemptTimeoutMs: 5_000, totalTimeoutMs: 10_000 });
...
```

and with an `AbortSignal`:

```ts
// The callback receives a signal, which is aborted when the attempt times out, when the total timeout is exceeded or
// when the signal from the options is aborted. Pass it on, so that the underlying work is cancelled as well.
const controller = new AbortController();
const goFetchData = await go((signal) => fetchData('users', { signal }), {
  attemptTimeoutMs: 5_000,
  signal: controller.signal,
});
...
```

and for synchronous functions:

```ts
const someData = ...
// Imagine a synchronous function for parsing data
const goParseData = goSync(() => parseData(someData));
// The goParseData value is either: {success: true, data: ...} or {success: false, error: ...}
if (goParseData.success) {
  const data = goParseData.data
  ...
}
```

The return value from the promise utils functions works very well with TypeScript inference. When you check the the
`success` property, TypeScript will infer the correct response type.

## API

The full `promise-utils` API consists of the following functions:

- `go(asyncFn, options)` - Executes the `asyncFn` with an `AbortSignal` and returns a response of type `GoResult`
- `goSync(fn)` - Executes the `fn` and returns a response of type `GoResult`
- `assertGoSuccess(goRes)` - Verifies that the `goRes` is a success response (`GoResultSuccess` type) and throws
  otherwise.
- `assertGoError(goRes)` - Verifies that the `goRes` is an error response (`GoResultError` type) and throws otherwise.
- `success(value)` - Creates a successful result value, specifically `{success: true, data: value}`
- `fail(error)` - Creates an error result, specifically `{success: false, error: error}`

and the following Typescript types:

- ```ts
  type GoResultSuccess<T> = { data: T; success: true; error: undefined };
  ```
- ```ts
  type GoResultError<E extends Error = Error> = { data: undefined; error: E; success: false };
  ```
- ```ts
  type GoResult<T, E extends Error = Error> = GoResultSuccess<T> | GoResultError<E>;
  ```
- ```ts
  interface GoAsyncOptions<E extends Error = Error> {
    retries?: number; // Number of retries to attempt if the go callback is unsuccessful.
    attemptTimeoutMs?: number | number[]; // The timeout for each attempt. Can provide an array for different timeouts for each attempt. If the array is shorter than the number of retries, the last value is used for all remaining attempts, if the length of the array is longer than the number of retries, the extra values are ignored.
    totalTimeoutMs?: number; // The maximum timeout for all attempts and delays. No more retries are performed after this timeout.
    delay?: StaticDelayOptions | RandomDelayOptions; // Type of the delay before each attempt. There is no delay before the first request.
    onAttemptError?: (goRes: GoResultError<E>) => void; // Callback invoked after each failed attempt is completed. This callback does not fire for the last attempt, when a "totalTimeoutMs" is exceeded or when the "signal" is aborted (these should be handled explicitly with the result of "go" call).
    signal?: AbortSignal; // Aborts the go call. The signal passed to the in-flight attempt is aborted, no more retries are performed and the abort reason is returned as the error.
  }
  ```
- ```ts
  interface StaticDelayOptions {
    type: 'static';
    delayMs: number;
  }
  ```
- ```ts
  interface RandomDelayOptions {
    type: 'random';
    minDelayMs: number;
    maxDelayMs: number;
  }
  ```

Careful, the `attemptTimeoutMs` value of `0` means timeout of 0 ms. If you want to have infinite timeout omit the key or
set it to `undefined`.

Each attempt gets its own `AbortSignal`. When an attempt times out or the total timeout is exceeded, the signal is
aborted and the error is a `GoTimeoutError`. When the `signal` from the options is aborted, the error is its abort
reason. A function that ignores the signal cannot be stopped. In that case `go` stops waiting for the function and
returns the error, but the function keeps running.

The module also exports these error classes:

- `GoWrappedError` - Wraps a value which is thrown by the go callback, or used as an abort reason, but which is not an
  `Error`. The difference between `GoWrappedError` and regular `Error` class is that you can access
  `GoWrappedError.reason` to get the original value.
- `GoTimeoutError` - The error of a timed out attempt and of an exceeded total timeout. Its `name` is `TimeoutError`,
  the same as the name of the error from `AbortSignal.timeout()`.

Take a look at the [implementation](./index.ts) and [tests](./index.test.ts) for detailed examples and usage.

## Motivation

### Verbosity and interoperability of try-catch pattern

```ts
// Verbose try catch
try {
  const data = await someAsyncCall();
  ...
} catch (e) {
  // The "e" is "unknown" because any value can be thrown in Javascript so casting is needed
  return logError((e as MyError).reason);
}

// Compare it to simpler version using go
const goRes = await go<MyData, MyError>(someAsyncCall);
if (!goRes.success) return logError(goRes.error.reason);
// At this point TypeScript infers that the error was handled and "goRes" must be a success response
const data = goRes.data;
...
```

Also, think about what happens when you want to handle multiple "can fail" operations in a single function call. You can
either:

1. Have them in a same try catch block - but then it's difficult to differentiate between what error has been thrown.
   Also this usually leads to a lot of code inside a try block and the catch clause acts more like "catch anything".
2. Use nested try catch blocks - but this hurts readability and forces you into the callback hell pattern.

### Consistent throwing of an `Error` instance

JavaScript supports throwing any expression, not just `Error` instances. This is also a reason why TypeScript infers the
error as `unknown` or `any` (see:
[useUnknownInCatchVariables](https://www.typescriptlang.org/tsconfig#useUnknownInCatchVariables)).

The error response from `go` and `goSync` always return an instance of the `Error` class. Of course, throwing custom
errors (derived from `Error`) is supported.

### Intentionally limited feature set

The go utils by design offer only very basic timeout and retry capabilities as these are often application specific and
could quickly result in bloated configuration. If you are looking for more complex features, consider using one of the
alternatives, e.g. https://github.com/lifeomic/attempt

## Limitations

There is a limitation when using class functions due to how javascript
[this](https://developer.mozilla.org/en-US/docs/Web/JavaScript/Reference/Operators/this) works.

```ts
class MyClass {
  constructor() {}
  get() {
    return this.getValue();
  }
  getValue() {
    return '123';
  }
}

const myClass = new MyClass();
const resWorks = goSync(() => myClass.get()); // This works
// However, seeing the line above it may be tempting to rewrite it to
const resFails = goSync(myClass.get); // This doesn't work
```

The problem is that the `this` keyword is determined by how a function is called and in the second example, the `this`
inside the `get` function is `undefined` which makes the `this.getValue()` throw an error.
