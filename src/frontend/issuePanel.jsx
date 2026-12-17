import React, { useEffect, useState } from 'react';
import ForgeReconciler, { Text, Heading, Stack, Inline, Lozenge, SectionMessage, Spinner, Strong, Code, DynamicTable } from '@forge/react';
import { invoke } from '@forge/bridge';

const LEVEL_APPEARANCE = { low: 'success', medium: 'moved', high: 'removed' };
const LEVEL_LABEL = { low: 'Low', medium: 'Medium', high: 'High' };
const MAX_DEPENDENTS = 10;
const MAX_FILES = 8;

const formatTime = (iso) => (iso ? String(iso).replace('T', ' ').slice(0, 16) + ' UTC' : 'unknown time');

const factorHead = {
  cells: [
    { key: 'name', content: 'Risk factor' },
    { key: 'value', content: 'Value' },
    { key: 'points', content: 'Points' },
  ],
};

const FactorTable = ({ factors }) => (
  <DynamicTable
    head={factorHead}
    rows={factors.map((f, i) => ({
      key: `f${i}`,
      cells: [
        { key: 'name', content: String(f.name) },
        { key: 'value', content: String(f.value) },
        { key: 'points', content: String(f.points) },
      ],
    }))}
  />
);

const FileList = ({ title, files }) => (
  <>
    <Heading as="h4">{title}</Heading>
    <Stack space="space.0">
      {files.map((p) => (
        <Code key={p}>{p}</Code>
      ))}
    </Stack>
  </>
);

const Footer = ({ data }) => <Text>{`Repository: ${data.repo} · indexed ${formatTime(data.indexedAt)}`}</Text>;

const Panel = ({ data }) => {
  const r = data.result;
  const dependents = r.dependents || [];
  const shown = dependents.slice(0, MAX_DEPENDENTS);
  const more = dependents.length - shown.length;
  const level = r.risk.level;
  const changedCount = r.changed.length;
  const factors = (r.risk && r.risk.factors) || [];
  return (
    <Stack space="space.150">
      <Inline space="space.100" alignBlock="center">
        <Lozenge appearance={LEVEL_APPEARANCE[level] || 'default'} isBold>
          {`${LEVEL_LABEL[level] || level} risk · ${r.risk.score}/100`}
        </Lozenge>
      </Inline>
      <Text>
        <Strong>{`${changedCount} ${changedCount === 1 ? 'file' : 'files'} changed, ${dependents.length} ${dependents.length === 1 ? 'file' : 'files'} can break`}</Strong>
      </Text>
      <FileList title="Changed files" files={r.changed.slice(0, MAX_FILES)} />
      {r.changed.length > MAX_FILES && <Text>{`and ${r.changed.length - MAX_FILES} more`}</Text>}
      {shown.length > 0 && (
        <>
          <Heading as="h4">Files that can break</Heading>
          <Stack space="space.0">
            {shown.map((d) => (
              <Text key={d.path}>
                <Code>{d.path}</Code>
                {` (depth ${d.depth})`}
              </Text>
            ))}
            {more > 0 && <Text>{`and ${more} more`}</Text>}
          </Stack>
        </>
      )}
      {r.reviewers && r.reviewers.length > 0 && (
        <>
          <Heading as="h4">Suggested reviewers</Heading>
          <Text>{r.reviewers.map((v) => `${v.author} (${v.count} changes)`).join(', ')}</Text>
        </>
      )}
      {r.testsToRun && r.testsToRun.length > 0 && <FileList title="Tests to run" files={r.testsToRun.slice(0, MAX_FILES)} />}
      {factors.length > 0 && (
        <>
          <Heading as="h4">Why this score</Heading>
          <FactorTable factors={factors} />
        </>
      )}
      {data.noCommits && (
        <SectionMessage appearance="information" title="No commit history">
          <Text>Owners and issue links need commits. An admin can add an access token on the CodeGraph admin page, then index again.</Text>
        </SectionMessage>
      )}
      <Footer data={data} />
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
        <Text>Reload the page. If the problem stays, ask an admin to index the repository again.</Text>
      </SectionMessage>
    );
  }
  if (!data) return <Spinner label="Loading" />;
  if (data.state === 'not-indexed') {
    return (
      <SectionMessage appearance="information" title="No repository is indexed">
        <Text>Ask an admin to open Jira settings &gt; Apps &gt; CodeGraph and index a repository.</Text>
      </SectionMessage>
    );
  }
  if (!data.result || !data.result.changed || data.result.changed.length === 0) {
    return (
      <Stack space="space.150">
        <SectionMessage appearance="information" title="No code change found">
          <Text>{`No commit names the issue key ${data.issueKey || ''}. Put the key in the commit message, for example "${data.issueKey || 'ABC-1'}: fix login".`}</Text>
        </SectionMessage>
        {data.noCommits && (
          <Text>No commits were loaded. Owners and issue links need commits. An admin can add an access token on the CodeGraph admin page.</Text>
        )}
        <Footer data={data} />
      </Stack>
    );
  }
  return <Panel data={data} />;
};

ForgeReconciler.render(
  <React.StrictMode>
    <App />
  </React.StrictMode>
);
