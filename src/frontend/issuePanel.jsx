import React, { useEffect, useState } from 'react';
import ForgeReconciler, { Text, Heading, Stack, Inline, Lozenge, Badge, SectionMessage, Spinner, Strong, DynamicTable } from '@forge/react';
import { invoke } from '@forge/bridge';

const LEVEL_APPEARANCE = { low: 'success', medium: 'moved', high: 'removed' };
const ACCESS_APPEARANCE = { reads: 'default', writes: 'removed', executes: 'moved' };
const MAX_COMMITS = 5;
const MAX_NAMES = 3;

const day = (iso) => (iso ? String(iso).slice(0, 10) : '');
const plural = (n, one, many) => `${n} ${n === 1 ? one : many}`;
const memberLabel = (m) => `${m.className ? `${m.className}.` : ''}${m.name}`;

const namesCell = (members, count) => {
  const names = members.slice(0, MAX_NAMES).map(memberLabel).join(', ');
  const more = (count === undefined ? members.length : count) - Math.min(members.length, MAX_NAMES);
  if (!members.length && count) return `${plural(count, 'test', 'tests')} (not listed)`;
  return more > 0 ? `${names} +${more} more` : names;
};

const Section = ({ title, children }) => (
  <Stack space="space.100">
    <Heading size="small">{title}</Heading>
    {children}
  </Stack>
);

const Changed = ({ members, total }) => (
  <Section title="Changed">
    <Stack space="space.050">
      {members.map((m) => (
        <Text key={m.methodId || `${m.filePath}:${m.lineStart}:${m.name}`}>
          {`${m.layer}: ${memberLabel(m)}, ${m.filePath}:${m.lineStart}`}
        </Text>
      ))}
      {total > members.length && <Text>{`+${total - members.length} more changed members`}</Text>}
    </Stack>
  </Section>
);

const CallPath = ({ path }) => (
  <Section title="Call path">
    <Inline space="space.075" alignBlock="center" shouldWrap>
      {path.map((p, i) => (
        <React.Fragment key={p.layer}>
          {i > 0 && <Text>→</Text>}
          <Badge>{p.layer}</Badge>
        </React.Fragment>
      ))}
    </Inline>
    <DynamicTable
      head={{ cells: [{ key: 'layer', content: 'Layer' }, { key: 'members', content: 'Members' }] }}
      rows={path.map((p) => ({
        key: p.layer,
        cells: [
          { key: 'layer', content: p.layer },
          { key: 'members', content: namesCell(p.members || [], p.count) },
        ],
      }))}
    />
  </Section>
);

const Tables = ({ tables }) => (
  <Section title="Database">
    <Stack space="space.050">
      {tables.map((t) => (
        <Inline key={`${t.name}:${t.access}`} space="space.100" alignBlock="center">
          <Text>{t.name}</Text>
          <Lozenge appearance={ACCESS_APPEARANCE[t.access] || 'default'}>{t.access}</Lozenge>
        </Inline>
      ))}
    </Stack>
  </Section>
);

const Reviewers = ({ reviewers }) => (
  <Section title="Suggested reviewers">
    <Stack space="space.050">
      {reviewers.map((r) => (
        <Text key={r.name}>{`${r.name}: ${plural(r.commits, 'commit', 'commits')}, last ${day(r.lastDate)}`}</Text>
      ))}
    </Stack>
  </Section>
);

const Reasons = ({ reasons }) => (
  <Section title="Why this score">
    <DynamicTable
      head={{ cells: [{ key: 'label', content: 'Reason' }, { key: 'points', content: 'Points' }] }}
      rows={reasons.map((r, i) => ({
        key: `r${i}`,
        cells: [
          { key: 'label', content: String(r.label) },
          { key: 'points', content: String(r.points) },
        ],
      }))}
    />
  </Section>
);

const Commits = ({ commits }) => (
  <Section title="Commits">
    <Stack space="space.050">
      {commits.slice(0, MAX_COMMITS).map((c) => (
        <Text key={`${c.sourceId}:${c.sha}`}>{`${String(c.sha).slice(0, 7)} ${c.author}, ${day(c.date)}: ${c.message}`}</Text>
      ))}
    </Stack>
  </Section>
);

const Panel = ({ data }) => {
  const { risk, stats } = data;
  return (
    <Stack space="space.200">
      <Stack space="space.100">
        <Inline space="space.100" alignBlock="center">
          <Lozenge appearance={LEVEL_APPEARANCE[risk.level] || 'default'} isBold>
            {`Risk ${risk.score} · ${risk.level}`}
          </Lozenge>
        </Inline>
        <Text>
          <Strong>{`${plural(stats.dependents, 'dependent', 'dependents')} · ${plural(stats.layersCrossed, 'layer', 'layers')} · ${plural(stats.testsCovering, 'test', 'tests')}`}</Strong>
        </Text>
      </Stack>
      {data.changed.length > 0 && <Changed members={data.changed} total={data.changedTotal} />}
      {data.path.length > 0 && <CallPath path={data.path} />}
      {data.tables.length > 0 && <Tables tables={data.tables} />}
      {data.reviewers.length > 0 && <Reviewers reviewers={data.reviewers} />}
      {risk.reasons.length > 0 && <Reasons reasons={risk.reasons} />}
      {data.commits.length > 0 && <Commits commits={data.commits} />}
      <Text>{`Answer size: ${data.answerTokens || 0} tokens`}</Text>
    </Stack>
  );
};

const View = ({ data }) => {
  const key = data.issueKey || 'the issue key';
  if (data.state === 'error') {
    return (
      <SectionMessage appearance="error" title="CodeGraph cannot load">
        <Text>{data.message || 'An error occurred.'}</Text>
      </SectionMessage>
    );
  }
  if (data.state === 'no-source') {
    return (
      <SectionMessage appearance="information" title="No code source">
        <Text>No code source is published. Ask a Jira admin to connect CodeGraph.exe or load the sample.</Text>
      </SectionMessage>
    );
  }
  if (data.state === 'no-commits') {
    return (
      <SectionMessage appearance="information" title="No commits">
        <Text>{`No commit mentions ${key} yet. Put ${key} in a commit message, then publish again.`}</Text>
      </SectionMessage>
    );
  }
  if (data.state === 'no-methods') {
    return (
      <Stack space="space.150">
        <SectionMessage appearance="information" title="No tracked code">
          <Text>These commits change no tracked code member (for example only a view or config).</Text>
        </SectionMessage>
        <Commits commits={data.commits || []} />
      </Stack>
    );
  }
  if (data.state === 'ok') return <Panel data={data} />;
  return (
    <SectionMessage appearance="error" title="CodeGraph cannot load">
      <Text>The answer has an unknown state.</Text>
    </SectionMessage>
  );
};

const App = () => {
  const [data, setData] = useState(null);

  useEffect(() => {
    invoke('getIssueImpact')
      .then(setData)
      .catch((e) => setData({ state: 'error', message: String((e && e.message) || e) }));
  }, []);

  if (!data) return <Spinner label="Loading" />;
  return <View data={data} />;
};

ForgeReconciler.render(
  <React.StrictMode>
    <App />
  </React.StrictMode>
);
