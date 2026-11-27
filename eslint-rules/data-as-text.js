// SR-23 (SPEC A55): the UI renders data as text only. This rule covers the
// parts lint can see: innerHTML, dangerouslySetInnerHTML, and href or src set
// from anything but a static path. Style values from data are checked in review.

const URL_ATTRIBUTES = new Set(['href', 'src']);

function propertyName(member) {
  if (!member.computed && member.property.type === 'Identifier') {
    return member.property.name;
  }
  if (member.property.type === 'Literal') {
    return member.property.value;
  }
  return undefined;
}

function findVariable(scope, name) {
  for (let current = scope; current; current = current.upper) {
    const variable = current.set.get(name);
    if (variable) {
      return variable;
    }
  }
  return undefined;
}

// A static path is a string written in the source: a literal, a template
// without expressions, a choice between static paths, or a const holding one.
function isStaticPath(node, scope) {
  switch (node.type) {
    case 'Literal':
      return typeof node.value === 'string';
    case 'TemplateLiteral':
      return node.expressions.length === 0;
    case 'ConditionalExpression':
      return (
        isStaticPath(node.consequent, scope) &&
        isStaticPath(node.alternate, scope)
      );
    case 'Identifier': {
      const definition = findVariable(scope, node.name)?.defs[0];
      return (
        definition?.type === 'Variable' &&
        definition.parent.kind === 'const' &&
        definition.node.init != null &&
        isStaticPath(definition.node.init, scope)
      );
    }
    default:
      return false;
  }
}

const dataAsText = {
  meta: {
    type: 'problem',
    docs: { description: 'SR-23: data is rendered as text only' },
    messages: {
      innerHtml: 'SR-23: no innerHTML; render data as text.',
      dangerouslySetInnerHtml:
        'SR-23: no dangerouslySetInnerHTML; render data as text.',
      dataUrl:
        'SR-23: only a static path may go into {{attribute}}, never a string from data.',
    },
    schema: [],
  },
  create(context) {
    const { sourceCode } = context;

    function checkUrl(attribute, value, node) {
      if (!isStaticPath(value, sourceCode.getScope(node))) {
        context.report({ node, messageId: 'dataUrl', data: { attribute } });
      }
    }

    return {
      MemberExpression(node) {
        if (propertyName(node) === 'innerHTML') {
          context.report({ node, messageId: 'innerHtml' });
        }
      },
      JSXAttribute(node) {
        if (node.name.type !== 'JSXIdentifier') {
          return;
        }
        const attribute = node.name.name;
        if (attribute === 'dangerouslySetInnerHTML') {
          context.report({ node, messageId: 'dangerouslySetInnerHtml' });
        } else if (
          URL_ATTRIBUTES.has(attribute) &&
          node.value?.type === 'JSXExpressionContainer'
        ) {
          checkUrl(attribute, node.value.expression, node);
        }
      },
      Property(node) {
        const key = node.computed ? undefined : node.key;
        if (
          (key?.type === 'Identifier' &&
            key.name === 'dangerouslySetInnerHTML') ||
          (key?.type === 'Literal' && key.value === 'dangerouslySetInnerHTML')
        ) {
          context.report({ node, messageId: 'dangerouslySetInnerHtml' });
        }
      },
      AssignmentExpression(node) {
        if (node.left.type !== 'MemberExpression') {
          return;
        }
        const attribute = propertyName(node.left);
        if (URL_ATTRIBUTES.has(attribute)) {
          checkUrl(attribute, node.right, node);
        }
      },
      CallExpression(node) {
        const [nameArgument, value] = node.arguments;
        if (
          node.callee.type === 'MemberExpression' &&
          propertyName(node.callee) === 'setAttribute' &&
          nameArgument?.type === 'Literal' &&
          URL_ATTRIBUTES.has(nameArgument.value) &&
          value
        ) {
          checkUrl(nameArgument.value, value, node);
        }
      },
    };
  },
};

export default {
  rules: { 'data-as-text': dataAsText },
};
