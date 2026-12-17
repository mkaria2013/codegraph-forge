import React, { useEffect, useState } from 'react';
import ForgeReconciler, { Text, Textfield, Button, Heading, Stack, Inline, SectionMessage, Strong } from '@forge/react';
import { invoke } from '@forge/bridge';

const App = () => {
  const [repoUrl, setRepoUrl] = useState('');
  const [ref, setRef] = useState('');
  const [message, setMessage] = useState(null); // {appearance, text}
  const [status, setStatus] = useState({ state: 'idle' });

  useEffect(() => {
    invoke('getConfig').then((c) => {
      setRepoUrl(c.repoUrl || '');
      setRef(c.ref || '');
    });
    invoke('getIndexStatus').then(setStatus);
  }, []);

  // Poll every 3 seconds while the index runs.
  useEffect(() => {
    if (status.state !== 'running') return undefined;
    const id = setInterval(() => {
      invoke('getIndexStatus').then(setStatus);
    }, 3000);
    return () => clearInterval(id);
  }, [status.state]);

  const save = async () => {
    const r = await invoke('saveConfig', { repoUrl, ref });
    setMessage(r.ok ? { appearance: 'confirmation', text: 'The settings are saved.' } : { appearance: 'error', text: r.error });
    return r.ok;
  };

  const indexNow = async () => {
    if (!(await save())) return;
    setStatus(await invoke('startIndex'));
  };

  const stats = status.stats || {};
  return (
    <Stack space="space.200">
      <Heading as="h2">CodeGraph</Heading>
      <Text>CodeGraph reads a public repository and shows, on each Jira issue, which files a change can break.</Text>
      <Textfield
        label="Public repository URL"
        placeholder="https://bitbucket.org/workspace/repo"
        value={repoUrl}
        onChange={(e) => setRepoUrl(e.target.value)}
      />
      <Textfield label="Branch (optional)" placeholder="main" value={ref} onChange={(e) => setRef(e.target.value)} />
      <Inline space="space.100">
        <Button onClick={save}>Save</Button>
        <Button appearance="primary" onClick={indexNow} isDisabled={status.state === 'running'}>
          Index now
        </Button>
      </Inline>
      {message && (
        <SectionMessage appearance={message.appearance}>
          <Text>{message.text}</Text>
        </SectionMessage>
      )}
      {status.state === 'running' && (
        <SectionMessage appearance="information" title="Index is running">
          <Text>CodeGraph downloads and reads the repository. This page checks the status every 3 seconds.</Text>
        </SectionMessage>
      )}
      {status.state === 'done' && (
        <SectionMessage appearance="success" title="Index is done">
          <Text>
            <Strong>{stats.filesParsed !== undefined ? stats.filesParsed : '?'}</Strong> files read,{' '}
            {stats.filesSkipped !== undefined ? stats.filesSkipped : 0} skipped
            {stats.truncated ? ' (the repository is larger than the limit)' : ''}.
          </Text>
          {status.message ? <Text>{status.message}</Text> : null}
          {status.finishedAt ? <Text>Finished: {status.finishedAt}</Text> : null}
        </SectionMessage>
      )}
      {status.state === 'error' && (
        <SectionMessage appearance="error" title="Index failed">
          <Text>{status.message || 'An unknown error occurred.'}</Text>
        </SectionMessage>
      )}
    </Stack>
  );
};

ForgeReconciler.render(
  <React.StrictMode>
    <App />
  </React.StrictMode>
);
