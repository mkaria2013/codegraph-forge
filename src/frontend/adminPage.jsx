import React, { useEffect, useState } from 'react';
import ForgeReconciler, { Text, Textfield, Button, Stack, Inline, SectionMessage, Strong, Label, HelperMessage, Box } from '@forge/react';
import { invoke } from '@forge/bridge';

const App = () => {
  const [repoUrl, setRepoUrl] = useState('');
  const [ref, setRef] = useState('');
  const [token, setToken] = useState('');
  const [hasToken, setHasToken] = useState(false);
  const [message, setMessage] = useState(null); // {appearance, text}
  const [status, setStatus] = useState({ state: 'idle' });

  useEffect(() => {
    invoke('getConfig').then((c) => {
      setRepoUrl(c.repoUrl || '');
      setRef(c.ref || '');
      setHasToken(Boolean(c.hasToken));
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

  const saveToken = async () => {
    const r = await invoke('saveToken', { token });
    setToken('');
    if (r.ok) setHasToken(true);
    setMessage(r.ok ? { appearance: 'confirmation', text: 'The token is saved.' } : { appearance: 'error', text: r.error });
  };

  const removeToken = async () => {
    const r = await invoke('clearToken');
    setHasToken(Boolean(r.hasToken));
    setMessage({ appearance: 'confirmation', text: 'The token is removed.' });
  };

  const indexNow = async () => {
    if (!(await save())) return;
    setStatus(await invoke('startIndex'));
  };

  const stats = status.stats || {};
  return (
    <Stack space="space.200">
      <Text>CodeGraph reads a public repository and shows, on each Jira issue, which files a change can break.</Text>
      <Box>
        <Label labelFor="cg-repo-url">Public repository URL</Label>
        <Textfield
          id="cg-repo-url"
          placeholder="https://github.com/owner/repo"
          value={repoUrl}
          onChange={(e) => setRepoUrl(e.target.value)}
        />
        <HelperMessage>A public GitHub or Bitbucket Cloud repository.</HelperMessage>
      </Box>
      <Box>
        <Label labelFor="cg-ref">Branch (optional)</Label>
        <Textfield id="cg-ref" placeholder="main" value={ref} onChange={(e) => setRef(e.target.value)} />
        <HelperMessage>Leave empty to use the default branch.</HelperMessage>
      </Box>
      <Box>
        <Label labelFor="cg-token">Access token (read-only, optional)</Label>
        {hasToken ? (
          <Inline space="space.100" alignBlock="center">
            <Text>A token is saved.</Text>
            <Button onClick={removeToken}>Remove token</Button>
          </Inline>
        ) : (
          <Inline space="space.100" alignBlock="center">
            <Textfield id="cg-token" type="password" value={token} onChange={(e) => setToken(e.target.value)} />
            <Button onClick={saveToken} isDisabled={!token}>
              Save token
            </Button>
          </Inline>
        )}
        <HelperMessage>
          Use a GitHub fine-grained token with public-repo read, or a Bitbucket app password as user:password. A token removes the anonymous rate limit, so more commit history loads. CodeGraph never shows the token again.
        </HelperMessage>
      </Box>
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
