import { type PipeTransform, UnprocessableEntityException } from "@nestjs/common";
import { type z } from "zod";

/** Validates and parses a request body or query against a zod schema. */
export class ZodValidationPipe<T extends z.ZodType> implements PipeTransform<unknown, z.infer<T>> {
  constructor(private readonly schema: T) {}

  transform(value: unknown): z.infer<T> {
    const result = this.schema.safeParse(value);
    if (!result.success) {
      throw new UnprocessableEntityException({
        code: "VALIDATION_FAILED",
        message: "The request is invalid.",
        details: result.error.issues.map((issue) => ({ path: issue.path.join("."), message: issue.message })),
      });
    }
    return result.data;
  }
}
