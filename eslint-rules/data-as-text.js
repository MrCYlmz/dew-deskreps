// SR-23 (SPEC A55): the UI renders data as text only. This rule covers the
// parts lint can see: innerHTML, outerHTML, dangerouslySetInnerHTML, and href
// or src set from anything but a static path, in JSX, DOM calls and object
// literals (which reach the DOM through JSX spreads and Object.assign). Style
// values from data are checked in review.

// HTML attribute names are case-insensitive, so URL names are compared in
// lower case; an `xlink:href` counts as an href, and so does `xlinkHref`,
// which Preact renames to href on SVG elements.
const URL_ATTRIBUTES = new Set(['href', 'src']);
const MARKUP_PROPERTIES = new Set(['innerHTML', 'outerHTML']);

function findVariable(scope, name) {
  for (let current = scope; current; current = current.upper) {
    const variable = current.set.get(name);
    if (variable) {
      return variable;
    }
  }
  return undefined;
}

// The initializer of the const an identifier names, with the scope it is
// declared in; a const already on the lookup path is a cycle and resolves to
// nothing.
function constInitializer(identifier, scope, visited) {
  const variable = findVariable(scope, identifier.name);
  const definition = variable?.defs[0];
  if (
    definition?.type !== 'Variable' ||
    definition.parent.kind !== 'const' ||
    definition.node.init == null ||
    visited.has(variable)
  ) {
    return undefined;
  }
  return {
    init: definition.node.init,
    scope: variable.scope,
    visited: new Set(visited).add(variable),
  };
}

// A string written in the source, directly or through a const.
function staticString(node, scope, visited = new Set()) {
  if (node.type === 'Literal' && typeof node.value === 'string') {
    return node.value;
  }
  if (node.type === 'TemplateLiteral' && node.expressions.length === 0) {
    return node.quasis[0].value.cooked;
  }
  if (node.type === 'Identifier') {
    const resolved = constInitializer(node, scope, visited);
    return resolved
      ? staticString(resolved.init, resolved.scope, resolved.visited)
      : undefined;
  }
  return undefined;
}

function urlAttribute(name) {
  const localName = name?.toLowerCase().split(':').pop();
  if (localName === 'xlinkhref') {
    return 'href';
  }
  return URL_ATTRIBUTES.has(localName) ? localName : undefined;
}

function memberName(member, scope) {
  if (!member.computed && member.property.type === 'Identifier') {
    return member.property.name;
  }
  return staticString(member.property, scope);
}

function propertyKeyName(property, scope) {
  if (!property.computed && property.key.type === 'Identifier') {
    return property.key.name;
  }
  return staticString(property.key, scope);
}

// `undefined` and `null` set no URL: Preact leaves the attribute out.
function isNoUrl(node, scope) {
  if (node.type === 'Literal') {
    return node.raw === 'null';
  }
  return (
    node.type === 'Identifier' &&
    node.name === 'undefined' &&
    !findVariable(scope, 'undefined')?.defs.length
  );
}

// A static path is a string written in the source: a literal, a template
// without expressions, a choice between static paths, or a const holding one.
// No URL at all is allowed wherever a static path is.
function isStaticPath(node, scope, visited = new Set()) {
  if (isNoUrl(node, scope)) {
    return true;
  }
  switch (node.type) {
    case 'Literal':
      return typeof node.value === 'string';
    case 'TemplateLiteral':
      return node.expressions.length === 0;
    case 'ConditionalExpression':
      return (
        isStaticPath(node.consequent, scope, visited) &&
        isStaticPath(node.alternate, scope, visited)
      );
    case 'Identifier': {
      const resolved = constInitializer(node, scope, visited);
      return (
        resolved !== undefined &&
        isStaticPath(resolved.init, resolved.scope, resolved.visited)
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
      markup: 'SR-23: no {{property}}; render data as text.',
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
        const property = memberName(node, sourceCode.getScope(node));
        if (MARKUP_PROPERTIES.has(property)) {
          context.report({ node, messageId: 'markup', data: { property } });
        }
      },
      JSXAttribute(node) {
        const name =
          node.name.type === 'JSXNamespacedName'
            ? `${node.name.namespace.name}:${node.name.name.name}`
            : node.name.name;
        if (name === 'dangerouslySetInnerHTML') {
          context.report({ node, messageId: 'dangerouslySetInnerHtml' });
          return;
        }
        const attribute = urlAttribute(name);
        if (attribute && node.value?.type === 'JSXExpressionContainer') {
          checkUrl(attribute, node.value.expression, node);
        }
      },
      Property(node) {
        // Properties in destructuring patterns read values; only object
        // literals can carry them to the DOM.
        if (node.parent.type !== 'ObjectExpression') {
          return;
        }
        const key = propertyKeyName(node, sourceCode.getScope(node));
        if (key === 'dangerouslySetInnerHTML') {
          context.report({ node, messageId: 'dangerouslySetInnerHtml' });
          return;
        }
        if (MARKUP_PROPERTIES.has(key)) {
          context.report({
            node,
            messageId: 'markup',
            data: { property: key },
          });
          return;
        }
        const attribute = urlAttribute(key);
        if (attribute) {
          checkUrl(attribute, node.value, node);
        }
      },
      AssignmentExpression(node) {
        if (node.left.type !== 'MemberExpression') {
          return;
        }
        const name = memberName(node.left, sourceCode.getScope(node));
        if (name === 'dangerouslySetInnerHTML') {
          context.report({ node, messageId: 'dangerouslySetInnerHtml' });
          return;
        }
        const attribute = urlAttribute(name);
        if (attribute) {
          checkUrl(attribute, node.right, node);
        }
      },
      CallExpression(node) {
        if (node.callee.type !== 'MemberExpression') {
          return;
        }
        const scope = sourceCode.getScope(node);
        const method = memberName(node.callee, scope);
        let nameArgument;
        let value;
        if (method === 'setAttribute') {
          [nameArgument, value] = node.arguments;
        } else if (method === 'setAttributeNS') {
          [, nameArgument, value] = node.arguments;
        } else {
          return;
        }
        const attribute =
          nameArgument && urlAttribute(staticString(nameArgument, scope));
        if (attribute && value) {
          checkUrl(attribute, value, node);
        }
      },
    };
  },
};

export default {
  rules: { 'data-as-text': dataAsText },
};
