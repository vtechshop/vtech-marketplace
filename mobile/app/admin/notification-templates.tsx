import React, { useState } from 'react';
import { View } from 'react-native';
import { AdminGate, AdminScroll, Mono, Pager, QueryError } from '../../src/components/admin-finance';
import { ADMIN_PERMISSIONS } from '../../src/features/admin/finance/access';
import { fieldErrorsOf, messageOf } from '../../src/features/admin/finance/shared';
import {
  channelLabel,
  usePreviewTemplate,
  usePublishTemplate,
  useTemplateCatalogue,
  useTemplates,
  type CatalogueEntry,
  type TemplatePayload,
} from '../../src/features/admin/notifications/useAdminNotifications';
import {
  Alert,
  AppText,
  Badge,
  Button,
  Card,
  EmptyState,
  Input,
  Loading,
  PageHeader,
  Row,
  Select,
  colors,
  radius,
  spacing,
} from '../../src/ui';

/**
 * ==========================================================================
 *  NOTIFICATION TEMPLATES — `AdminNotificationTemplates` in
 *  `pages/admin/AdminNotifications.jsx`
 * ==========================================================================
 *
 * The wording that goes out under the platform's name.
 *
 * PUBLISHING CREATES A NEW VERSION AND NEVER EDITS ONE — so the button says
 * "Publish", not "Save". That wording matters: an administrator who believes
 * they are editing will be surprised that old notifications did not change,
 * and one who knows they are publishing will not.
 *
 * The variable list for the chosen notification is shown with the fields,
 * because the allowlist is enforced on publish and an administrator guessing at
 * names would otherwise find out by being refused.
 *
 * Every route here requires `notification:template:manage`.
 */

function TemplateEditor({
  catalogue,
  onClose,
  onPublished,
}: {
  catalogue: CatalogueEntry[];
  onClose: () => void;
  onPublished: (version: number, type: string) => void;
}) {
  const [type, setType] = useState(catalogue[0]?.type ?? '');
  const [channel, setChannel] = useState(() => {
    const first = catalogue[0]?.channels ?? [];
    return first.length === 0 || first.includes('IN_APP') ? 'IN_APP' : first[0];
  });
  const [subject, setSubject] = useState('');
  const [title, setTitle] = useState('');
  const [body, setBody] = useState('');

  const publish = usePublishTemplate();
  const preview = usePreviewTemplate();

  const definition = catalogue.find((entry) => entry.type === type);
  const channels = definition?.channels?.length ? definition.channels : ['IN_APP'];
  const variables = definition?.variables ?? [];

  const payload: TemplatePayload = {
    type,
    channel,
    ...(channel === 'EMAIL' && subject.trim() ? { subject: subject.trim() } : {}),
    title: title.trim(),
    body: body.trim(),
  };

  const ready = Boolean(type) && title.trim().length > 0 && body.trim().length > 0;
  const failure = publish.error ?? preview.error;
  const errors = fieldErrorsOf(failure);
  const hasFieldError = Boolean(errors.subject || errors.title || errors.body);
  const rendered = preview.data?.preview ?? null;

  return (
    <Card style={{ gap: spacing.md }} testID="template-editor">
      <AppText variant="heading" accessibilityRole="header">
        Publish a template version
      </AppText>

      <Alert tone="warning">
        Publishing creates a new version. Notifications already sent keep the wording they were sent with — this only affects what goes out from now on.
      </Alert>

      <View>
        <Select
          label="Notification"
          value={type}
          options={catalogue.map((entry) => ({ value: entry.type, label: entry.type }))}
          onChange={(next) => {
            setType(next);
            // A channel the newly chosen notification does not use cannot be published to.
            const allowed = catalogue.find((entry) => entry.type === next)?.channels ?? ['IN_APP'];
            if (!allowed.includes(channel)) setChannel(allowed[0] ?? 'IN_APP');
            preview.reset();
          }}
          testID="template-type"
        />
        <Select
          label="Channel"
          value={channel}
          options={channels.map((value) => ({ value, label: channelLabel(value) }))}
          onChange={(next) => {
            setChannel(next);
            preview.reset();
          }}
          testID="template-channel"
        />
      </View>

      {/* The allowlist, shown rather than discovered by being refused. */}
      {definition ? (
        <View
          style={{ backgroundColor: colors.surfaceMuted, borderRadius: radius.md, padding: spacing.md, gap: spacing.xs }}
          testID="template-variables"
        >
          <AppText variant="smallStrong">Available variables</AppText>
          <Mono>{variables.map((name) => `{{${name}}}`).join('  ') || 'none'}</Mono>
          <AppText variant="caption" color={colors.muted}>
            Only these can be used. There is no other template syntax — no conditionals, no loops, no code. Values
            are escaped automatically.
          </AppText>
        </View>
      ) : null}

      <View>
        {channel === 'EMAIL' ? (
          <Input
            label="Subject"
            value={subject}
            onChangeText={setSubject}
            maxLength={200}
            error={errors.subject}
            testID="template-subject"
          />
        ) : null}
        <Input
          label="Title"
          value={title}
          onChangeText={setTitle}
          maxLength={200}
          error={errors.title}
          testID="template-title"
        />
        <Input
          label="Body"
          value={body}
          onChangeText={setBody}
          multiline
          maxLength={5000}
          error={errors.body}
          testID="template-body"
        />
      </View>

      {rendered ? (
        <View
          style={{
            borderWidth: 1,
            borderColor: colors.border,
            borderRadius: radius.md,
            padding: spacing.md,
            gap: spacing.xs,
          }}
          testID="template-preview"
        >
          <AppText variant="caption" color={colors.muted}>
            Preview
          </AppText>
          {rendered.subject ? <AppText variant="small">{`Subject: ${rendered.subject}`}</AppText> : null}
          <AppText variant="bodyStrong">{rendered.title}</AppText>
          <AppText variant="small" color={colors.muted}>
            {rendered.body}
          </AppText>
        </View>
      ) : null}

      {failure && !hasFieldError ? (
        <Alert tone="danger" testID="template-failure">
          {messageOf(failure)}
        </Alert>
      ) : null}

      <View style={{ gap: spacing.sm }}>
        <Button
          title="Publish"
          disabled={!ready || preview.isPending}
          loading={publish.isPending}
          onPress={() => {
            preview.reset();
            publish.mutate(payload, {
              onSuccess: (data) => onPublished(data.template.version, data.template.type),
            });
          }}
          testID="template-publish"
        />
        <Button
          title="Preview"
          variant="secondary"
          disabled={!ready || publish.isPending}
          loading={preview.isPending}
          onPress={() => {
            publish.reset();
            preview.mutate({
              ...payload,
              // Sample values, filtered to the allowlist by the server.
              data: Object.fromEntries(variables.map((name) => [name, `«${name}»`])),
            });
          }}
          testID="template-preview-run"
        />
        <Button title="Cancel" variant="ghost" onPress={onClose} disabled={publish.isPending} testID="template-cancel" />
      </View>
    </Card>
  );
}

function Templates() {
  const [editing, setEditing] = useState(false);
  const [page, setPage] = useState(1);
  const [published, setPublished] = useState<string | null>(null);

  const catalogue = useTemplateCatalogue();
  const templates = useTemplates({ page, limit: 50 });

  const items = templates.data?.items ?? [];
  const failed = templates.isError || catalogue.isError;

  return (
    <AdminScroll
      refreshing={templates.isRefetching || catalogue.isRefetching}
      onRefresh={() => {
        void templates.refetch();
        void catalogue.refetch();
      }}
      testID="admin-notification-templates"
    >
      <PageHeader
        title="Notification templates"
        description="The wording that goes out under the platform's name. Every change is a new version; nothing already sent is rewritten."
      />

      {published ? (
        <Alert tone="success" testID="template-published">
          {published}
        </Alert>
      ) : null}

      {!editing ? (
        <Button
          title="Publish a version"
          // The form needs the catalogue: it is where the notification types and their variables come from.
          disabled={!catalogue.data}
          onPress={() => {
            setPublished(null);
            setEditing(true);
          }}
          testID="templates-new"
        />
      ) : null}

      {editing && catalogue.data ? (
        <TemplateEditor
          catalogue={catalogue.data.catalogue}
          onClose={() => setEditing(false)}
          onPublished={(version, type) => {
            setPublished(`Version ${version} published for ${type}.`);
            setEditing(false);
          }}
        />
      ) : null}

      {catalogue.isPending || templates.isPending ? <Loading /> : null}

      {/*
        Silence here would be read as "nothing has been published", which is a
        statement about the platform's wording. A screen that could not ask must
        say so rather than imply the defaults are in use.
      */}
      {failed ? (
        <QueryError
          title="Could not load the published templates"
          error={templates.error ?? catalogue.error}
          onRetry={() => {
            if (templates.isError) void templates.refetch();
            if (catalogue.isError) void catalogue.refetch();
          }}
          testID="templates-error"
        />
      ) : null}

      {!templates.isPending && !templates.isError && items.length === 0 ? (
        <EmptyState
          title="Using the built-in wording"
          description="No custom templates have been published. The platform's default text is being used, so notifications work out of the box."
        />
      ) : null}

      {!templates.isPending && !templates.isError
        ? items.map((template) => (
            <Card key={template.id} testID={`template-${template.id}`} style={{ gap: spacing.xs }}>
              <AppText variant="bodyStrong">{template.type}</AppText>
              <Row gap={spacing.sm} style={{ flexWrap: 'wrap' }}>
                <Badge label={channelLabel(template.channel)} />
                <Badge
                  label={`v${template.version}${template.active ? ' · live' : ' · superseded'}`}
                  tone={template.active ? 'success' : 'neutral'}
                />
              </Row>
              {template.subject ? (
                <AppText variant="caption" color={colors.muted}>
                  {`Subject: ${template.subject}`}
                </AppText>
              ) : null}
              <AppText variant="small">{template.title}</AppText>
              <AppText variant="small" color={colors.muted}>
                {template.body}
              </AppText>
              {(template.variables ?? []).length > 0 ? (
                <Mono>{template.variables.map((name) => `{{${name}}}`).join(' ')}</Mono>
              ) : null}
            </Card>
          ))
        : null}

      {!templates.isPending && !templates.isError ? (
        <Pager pagination={templates.data?.pagination} onPage={setPage} testID="templates-pager" />
      ) : null}

      <AppText variant="caption" color={colors.muted}>
        Templates cannot be edited or deleted — only superseded. A notification records the version it was
        rendered from, so correcting wording today never changes what somebody was told last month.
      </AppText>
    </AdminScroll>
  );
}

export default function AdminNotificationTemplatesScreen() {
  return (
    <AdminGate title="Notification templates" permission={ADMIN_PERMISSIONS.NOTIFICATION_TEMPLATE_MANAGE}>
      <Templates />
    </AdminGate>
  );
}
