import React, { useEffect, useState } from 'react';
import ForgeReconciler, {
  Text,
  Textfield,
  Button,
  Stack,
  Inline,
  SectionMessage,
  Strong,
  Label,
  HelperMessage,
  Box,
  Heading,
  Code,
  CodeBlock,
  DynamicTable,
  Spinner,
} from '@forge/react';
import { invoke } from '@forge/bridge';

const HEAD = {
  cells: ['Product', 'Source', 'Solution or project', 'Language', 'Nodes', 'Edges', 'Commits', 'Last publish'].map((content) => ({
    key: content,
    content,
  })),
};

const App = () => {
  const [sources, setSources] = useState(null);
  const [info, setInfo] = useState({ url: '', hasSecret: false, secretCreatedAt: null });
  const [productId, setProductId] = useState('my-product');
  const [sourceId, setSourceId] = useState('main');
  const [newSecret, setNewSecret] = useState(null); // shown one time only
  const [message, setMessage] = useState(null); // {appearance, text}
  const [loading, setLoading] = useState(false);

  const refresh = () => {
    invoke('listSources').then(setSources);
    invoke('getUploadInfo').then(setInfo);
  };

  useEffect(refresh, []);

  const createSecret = async () => {
    const r = await invoke('createUploadSecret');
    if (r.ok) {
      setNewSecret(r.secret);
      setInfo({ ...info, hasSecret: true, secretCreatedAt: r.createdAt });
      setMessage(null);
    } else {
      setMessage({ appearance: 'error', text: r.error });
    }
  };

  const loadSample = async () => {
    setLoading(true);
    setMessage(null);
    try {
      const r = await invoke('loadSample');
      if (r && r.ok) {
        const n = r.counts && r.counts.nodes ? r.counts.nodes.toLocaleString('en-US') : '1,316';
        setMessage({ appearance: 'confirmation', text: `Sample loaded: ${n} members from eShopOnWeb. Open an issue with a CG- key or ask Rovo.` });
        refresh();
      } else {
        setMessage({ appearance: 'warning', text: (r && r.error) || 'The sample did not load.' });
      }
    } catch (e) {
      setMessage({ appearance: 'warning', text: String((e && e.message) || e) });
    } finally {
      setLoading(false);
    }
  };

  const command = `CodeGraph.exe --publish --solution "C:\\path\\App.sln" --product ${productId || '<id>'} --source ${sourceId || '<id>'} --url "${info.url}"`;
  const javaCommand = `$env:CODEGRAPH_UPLOAD_URL = "${info.url}"\njava -jar codegraph-java.jar "C:\\path\\project" --publish --product ${productId || '<id>'} --source ${sourceId || '<id>'}`;

  const rows = (sources || []).map((s) => ({
    key: `${s.productId}/${s.sourceId}`,
    cells: [
      { key: 'p', content: s.productId },
      { key: 's', content: s.sourceId },
      { key: 'sol', content: s.solution },
      { key: 'lang', content: s.language === 'java' ? 'Java' : '.NET' },
      { key: 'n', content: String(s.nodes) },
      { key: 'e', content: String(s.edges) },
      { key: 'c', content: String(s.commits) },
      { key: 't', content: s.updatedAt },
    ],
  }));

  return (
    <Stack space="space.300">
      <Text>.NET and Java call graph for Jira and Rovo. Your code stays on your machine; only signatures and links are sent.</Text>

      <Stack space="space.100">
        <Heading size="medium">Code sources</Heading>
        {sources && sources.length === 0 ? (
          <Text>No code source is published yet. Connect CodeGraph below, or load the sample.</Text>
        ) : (
          <DynamicTable head={HEAD} rows={rows} />
        )}
      </Stack>

      <Stack space="space.150">
        <Heading size="medium">Connect CodeGraph (.NET or Java)</Heading>
        <Box>
          <Label labelFor="cg-upload-url">Upload URL</Label>
          <Textfield id="cg-upload-url" value={info.url} isReadOnly />
        </Box>
        <Inline space="space.100" alignBlock="center">
          <Button appearance="primary" onClick={createSecret}>
            Create upload secret
          </Button>
          {info.hasSecret && info.secretCreatedAt ? <Text>A secret exists (created {info.secretCreatedAt})</Text> : null}
        </Inline>
        <HelperMessage>Creating a new secret replaces the old secret. Update the environment variable after that.</HelperMessage>
        {newSecret && (
          <SectionMessage appearance="warning" title="Copy the secret now">
            <Text>This secret does not show again. Creating a new secret replaces this secret.</Text>
            <Text>Run this line in PowerShell before you run CodeGraph:</Text>
            <CodeBlock language="powershell" text={`$env:CODEGRAPH_UPLOAD_SECRET = "${newSecret}"`} />
          </SectionMessage>
        )}
        <Box>
          <Label labelFor="cg-product">Product id</Label>
          <Textfield id="cg-product" value={productId} onChange={(e) => setProductId(e.target.value)} />
        </Box>
        <Box>
          <Label labelFor="cg-source">Source id</Label>
          <Textfield id="cg-source" value={sourceId} onChange={(e) => setSourceId(e.target.value)} />
        </Box>
        <Text>
          <Strong>Command for .NET (C#).</Strong> The secret goes in the environment variable <Code>CODEGRAPH_UPLOAD_SECRET</Code>.
        </Text>
        <CodeBlock language="powershell" text={command} />
        <Text>
          <Strong>Command for Java (Spring Boot, Hibernate).</Strong> The secret goes in the same environment variable. The project is read from source; it is not built.
        </Text>
        <CodeBlock language="powershell" text={javaCommand} />
      </Stack>

      <Stack space="space.100">
        <Heading size="medium">Sample</Heading>
        <Inline>
          <Button onClick={loadSample} isDisabled={loading}>Load sample (eShopOnWeb)</Button>
          {loading && <Spinner label="Loading the sample" />}
        </Inline>
      </Stack>

      {message && (
        <SectionMessage appearance={message.appearance}>
          <Text>{message.text}</Text>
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
