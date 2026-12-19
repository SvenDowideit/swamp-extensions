import { useEffect } from 'react';
import { useDataChanges, useRequest } from '@swamp-club/app-sdk/react';
import { contents, newest, RELEASE_TRAIN, WORKFLOW, type Row } from './rows.ts';

function predicate(spec: string) {
  return 'modelType == ' + RELEASE_TRAIN +
    ' && modelName == "release-train" && specName == "' + spec + '"';
}

export function useReleaseTrain() {
  const changes = useDataChanges({ types: [WORKFLOW] });
  const summary = useRequest('data.query', {
    predicate: predicate('summary'),
    limit: 20,
  });
  const nodes = useRequest('data.query', {
    predicate: predicate('node'),
    limit: 500,
  });
  const plan = useRequest('data.query', {
    predicate: predicate('plan'),
    limit: 20,
  });
  const graph = useRequest('data.query', {
    predicate: predicate('graph'),
    limit: 20,
  });
  const version = changes.version;
  const refetch = () => {
    summary.refetch();
    nodes.refetch();
    plan.refetch();
    graph.refetch();
  };
  useEffect(() => {
    if (version > 0) refetch();
  }, [version]);
  const rows: Row[] = contents(summary.data);
  return {
    mode: changes.mode,
    summary: newest(rows, 'generatedAt'),
    nodes: contents(nodes.data),
    plan: newest(contents(plan.data), 'generatedAt'),
    graph: newest(contents(graph.data), 'generatedAt'),
    loading: summary.loading || nodes.loading,
    error: summary.error ?? nodes.error ?? plan.error,
    refetch,
  };
}

