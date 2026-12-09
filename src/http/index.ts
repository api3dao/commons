import axios, { type AxiosError, type AxiosResponse, type Method } from 'axios';

import { go, type GoAsyncOptions } from '../promise-utils/index.js';

const DEFAULT_TIMEOUT_MS = 10_000;

export interface Request {
  readonly method: Method;
  readonly url: string;
  readonly headers?: Record<string, string>;
  readonly queryParams?: Record<string, any>;
  readonly timeout?: number;
  readonly body?: unknown;
}

export interface ErrorResponse {
  readonly response: unknown;
  readonly message: string;
  readonly code: string | undefined;
}

export const extractAxiosErrorData = (error: AxiosError): ErrorResponse => {
  // Inspired by: https://axios-http.com/docs/handling_errors
  return {
    response: error.response?.data,
    message: error.message,
    code: error.code,
  };
};

interface ExecuteRequestSuccess<T> {
  success: true;
  errorData: undefined;
  data: T;
  statusCode: number;
}
interface ExecuteRequestError {
  success: false;
  errorData: ErrorResponse;
  data: undefined;
  statusCode: number | undefined;
}

export type ExecuteRequestResult<T> = ExecuteRequestError | ExecuteRequestSuccess<T>;

export async function executeRequest<T>(
  request: Request,
  options?: GoAsyncOptions<AxiosError>
): Promise<ExecuteRequestResult<T>> {
  const { url, method, body, headers = {}, queryParams = {}, timeout = DEFAULT_TIMEOUT_MS } = request;

  const goAxios = await go<AxiosResponse<T>, AxiosError>(
    async (signal) =>
      axios({
        url,
        method,
        headers,
        data: body,
        params: queryParams,
        timeout,
        signal,
      }),
    options
  );
  if (!goAxios.success) {
    const error: Error = goAxios.error;

    // The error is not an AxiosError when "go" times out or when its signal is aborted.
    if (!axios.isAxiosError(error)) {
      const errorData = { response: undefined, message: error.message, code: undefined };
      return { success: false, errorData, data: undefined, statusCode: undefined };
    }

    return { success: false, errorData: extractAxiosErrorData(error), data: undefined, statusCode: error.status };
  }

  const response = goAxios.data;

  return { success: true, errorData: undefined, data: response.data, statusCode: response.status };
}
