import { Suspense, lazy } from 'react';

export interface CodeEditorProps {
  value: string;
  onChange?: (val: string) => void;
  format?: 'caddyfile' | 'json';
  readOnly?: boolean;
  height?: string;
  completionVars?: string[];
  completionPaths?: string[];
  diagnosticError?: string | null;
}

const LazyCodeEditorImpl = lazy(() => import('./CodeEditorImpl'));

export function CodeEditor(props: CodeEditorProps) {
  const height = props.height ?? '540px';
  return (
    <Suspense
      fallback={
        <div
          style={height === '100%' ? undefined : { height }}
          className={`flex w-full items-center justify-center bg-[#11141b] text-xs text-[#697084] ${
            height === '100%' ? 'h-full min-h-[160px]' : ''
          }`}
        />
      }
    >
      <LazyCodeEditorImpl {...props} />
    </Suspense>
  );
}
