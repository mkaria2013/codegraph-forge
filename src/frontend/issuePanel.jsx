import React, { useEffect, useState } from 'react';
import ForgeReconciler, { Text, Heading, Stack, Inline, Lozenge, SectionMessage, Spinner, Strong, Code } from '@forge/react';
import { invoke } from '@forge/bridge';

const LEVEL_APPEARANCE = { low: 'success', medium: 'moved', high: 'removed' };

const Panel = ({ data }) => {
  const r = data.result;
  const deps = (r.dependents || []).slice(0, 8);
  const more = (r.dependents || []).length - deps.length;
  return (
    <Stack space="space.100">
      <Inline space="space.100" alignBlock="center">
        <Lozenge appearance={LEVEL_APPEARANCE[r.risk.level] || 'default'} isBold>
          {`${r.risk.level} risk`}
        </Lozenge>
        <Text>
          <Strong>Score {r.risk.score}/100</Strong>
        </Text>
      </Inline>
      <Text>{`${r.changed.length} files changed · ${(r.dependents || []).length} dependents`}</Text>
      <Heading as="h4">Changed files</Heading>
      <Stack space="space.0">
        {r.changed.slice(0, 8).map((p) => (
          <Code key={p}>{p}</Code>
        ))}
      </Stack>
      {deps.length > 0 && <Heading as="h4">Top dependents</Heading>}
      <Stack space="space.0">
        {deps.map((d) => (
          <Text key={d.path}>{`${d.path} (depth ${d.depth})`}</Text>
        ))}
        {more > 0 && <Text>{`and ${more} more`}</Text>}
      </Stack>
      {r.reviewers && r.reviewers.length > 0 && (
        <>
          <Heading as="h4">Suggested reviewers</Heading>
          <Text>{r.reviewers.map((v) => `${v.author} (${v.count})`).join(', ')}</Text>
        </>
      )}
      {r.testsToRun && r.testsToRun.length > 0 && (
        <>
          <Heading as="h4">Tests to run</Heading>
          <Stack space="space.0">
            {r.testsToRun.slice(0, 8).map((t) => (
              <Code key={t}>{t}</Code>
            ))}
          </Stack>
        </>
      )}
    </Stack>
  );
};

const App = () => {
  const [data, setData] = useState(null);
  const [error, setError] = useState(null);

  useEffect(() => {
    invoke('getIssueImpact')
      .then(setData)
      .catch((e) => setError(String((e && e.message) || e)));
  }, []);

  if (error) {
    return (
      <SectionMessage appearance="error" title="CodeGraph cannot load">
        <Text>{error}</Text>
      </SectionMessage>
    );
  }
  if (!data) return <Spinner label="Loading" />;
  if (data.state === 'not-indexed') {
    return (
      <SectionMessage appearance="info" title="No repository is indexed">
        <Text>An admin must open Jira settings &gt; Apps &gt; CodeGraph and index a repository.</Text>
      </SectionMessage>
    );
  }
  if (!data.result || !data.result.changed || data.result.changed.length === 0) {
    return (
      <SectionMessage appearance="info" title="No code change found">
        <Text>{`No commit in ${data.repo} names the issue key ${data.issueKey || ''} yet.`}</Text>
      </SectionMessage>
    );
  }
  return <Panel data={data} />;
};

ForgeReconciler.render(
  <React.StrictMode>
    <App />
  </React.StrictMode>
);
