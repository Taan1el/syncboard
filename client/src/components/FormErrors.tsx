import { useEffect, useRef } from 'react';

/** One thing that went wrong. `field` is the id of the input it is about, when there is one. */
export interface FormProblem {
  field?: string;
  message: string;
}

/**
 * Lists what went wrong after a failed submit. It takes focus when it appears, and each
 * problem that belongs to a field links to that field.
 */
export function FormErrors({ problems }: { problems: FormProblem[] }) {
  const box = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (problems.length > 0) box.current?.focus();
  }, [problems]);
  if (problems.length === 0) return null;
  return (
    <div ref={box} className="error-summary" role="alert" tabIndex={-1} aria-labelledby="error-summary-title">
      <h3 id="error-summary-title">There is a problem</h3>
      <ul>
        {problems.map((problem) => (
          <li key={problem.message}>
            {problem.field ? (
              <a
                href={`#${problem.field}`}
                onClick={(e) => {
                  e.preventDefault();
                  document.getElementById(problem.field as string)?.focus();
                }}
              >
                {problem.message}
              </a>
            ) : (
              problem.message
            )}
          </li>
        ))}
      </ul>
    </div>
  );
}

/** The same text as in the summary, beside the field it is about. */
export function FieldError({ id, message }: { id: string; message: string | undefined }) {
  if (!message) return null;
  return (
    <p id={id} className="field-error">
      <span className="sr-only">Error: </span>
      {message}
    </p>
  );
}
