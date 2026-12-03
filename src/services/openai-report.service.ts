import { z } from "zod";
import { HttpError } from "../utils/http-error.js";

type Input =
  | { type: "input_text"; text: string }
  | { type: "input_file"; filename: string; file_data: string };
export async function requestReportJson<T extends z.ZodType>(options: {
  schema: T;
  name: string;
  operation: string;
  instructions: string;
  content: Input[];
  timeout: number;
  webSources?: Set<string>;
}): Promise<z.infer<T>> {
  const key = process.env.OPENAI_API_KEY?.trim();
  if (!key)
    throw new HttpError(
      503,
      options.operation + " needs OPENAI_API_KEY in the backend environment.",
    );
  const signal = AbortSignal.timeout(options.timeout);
  const { $schema, ...schema } = z.toJSONSchema(options.schema);
  const incomplete = () =>
    new HttpError(
      422,
      options.operation +
        " did not finish completely. Try a clearer or smaller report.",
    );
  try {
    const response = await fetch("https://api.openai.com/v1/responses", {
      method: "POST",
      signal,
      redirect: "error",
      headers: {
        Authorization: "Bearer " + key,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        model: options.webSources
          ? process.env.OPENAI_SEARCH_MODEL?.trim() || "gpt-5.4-mini"
          : process.env.OPENAI_PDF_MODEL?.trim() || "gpt-4.1",
        ...(options.webSources && {
          tools: [{ type: "web_search" }],
          tool_choice: "required",
          include: ["web_search_call.action.sources"],
        }),
        store: false,
        max_output_tokens: 32768,
        instructions: options.instructions,
        input: [{ role: "user", content: options.content }],
        text: {
          format: {
            type: "json_schema",
            name: options.name,
            strict: true,
            schema,
          },
        },
      }),
    });
    if (!response.ok) {
      if (response.status === 401) {
        const body = await response.json().catch(() => null);
        if (body?.error?.code === "expired_secret_key")
          throw new HttpError(
            503,
            "OpenAI reports that the backend API key has expired. Update OPENAI_API_KEY and restart the backend.",
          );
      }
      if ([401, 403, 404].includes(response.status))
        throw new HttpError(
          503,
          "Check the backend OpenAI API key and report model access.",
        );
      if (response.status === 429)
        throw new HttpError(
          503,
          "OpenAI’s quota or rate limit was reached. Check API billing or try again later.",
        );
      if ([400, 413].includes(response.status))
        throw new HttpError(
          422,
          "OpenAI could not process this report. Check the configured model or try a smaller file.",
        );
      throw new HttpError(
        502,
        "The report conversion service is unavailable. Try again.",
      );
    }
    const body = await response.json();
    if (options.webSources) {
      const calls = body.output?.filter(
        (item: { type: string; status: string }) =>
          item.type === "web_search_call" && item.status === "completed",
      );
      if (!calls?.length)
        throw new HttpError(
          502,
          "Public company search did not complete. Try again.",
        );
      for (const call of calls) {
        for (const source of call.action?.sources ?? []) {
          if (typeof source.url === "string")
            options.webSources.add(source.url);
        }
      }
      for (const item of body.output) {
        for (const part of item.content ?? []) {
          for (const citation of part.annotations ?? []) {
            if (
              citation.type === "url_citation" &&
              typeof citation.url === "string"
            )
              options.webSources.add(citation.url);
          }
        }
      }
    }
    const envelope = z
      .object({
        status: z.string(),
        output: z.array(
          z.object({
            type: z.string(),
            content: z
              .array(
                z.object({ type: z.string(), text: z.string().optional() }),
              )
              .optional(),
          }),
        ),
      })
      .parse(body);
    const parts = envelope.output
      .filter((o) => o.type === "message")
      .flatMap((o) => o.content ?? []);
    if (
      envelope.status !== "completed" ||
      parts.some((p) => p.type === "refusal")
    )
      throw incomplete();
    const raw = parts
      .filter((p) => p.type === "output_text")
      .map((p) => p.text)
      .join("");
    return options.schema.parse(JSON.parse(raw));
  } catch (e) {
    if (e instanceof HttpError) throw e;
    if (signal.aborted)
      throw new HttpError(
        504,
        options.operation + " timed out. Try a smaller report.",
      );
    if (e instanceof SyntaxError || e instanceof z.ZodError) throw incomplete();
    throw new HttpError(
      502,
      "Could not reach the report conversion service. Please try again.",
    );
  }
}
