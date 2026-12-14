import * as FormData from 'form-data';
import { Axios } from 'axios';
import { HttpStatus } from '@nestjs/common';
import { ServiceError } from '@/modules/Items/ServiceError';

/**
 * Evenbooks M7e (B2): Gotenberg failed (an error status or unreachable). A `ServiceError`, so every
 * PDF route answers a clean JSON 503 instead of sending Gotenberg's error body as a PDF.
 */
export class GotenbergError extends ServiceError {
  constructor(public readonly cause?: unknown) {
    super(
      'PDF_SERVICE_UNAVAILABLE',
      'The PDF could not be created right now. Please try again later.',
      undefined,
      HttpStatus.SERVICE_UNAVAILABLE,
    );
  }
}

export class GotenbergUtils {
  public static assert(condition: boolean, message: string): asserts condition {
    if (!condition) {
      throw new Error(message);
    }
  }

  public static async fetch(endpoint: string, data: FormData): Promise<Buffer> {
    try {
      const response = await new Axios({
        headers: {
          ...data.getHeaders(),
        },
        responseType: 'arraybuffer', // This ensures you get a Buffer bac
        // Evenbooks M7e (B2): the bare Axios class resolves on any status; only 2xx is a PDF.
        validateStatus: (status) => status >= 200 && status < 300,
      }).post(endpoint, data);
      return response.data;
    } catch (error) {
      console.error(error);
      // Evenbooks M7e (B2): rethrow instead of resolving to undefined.
      throw new GotenbergError(error);
    }
  }
}
