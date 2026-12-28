'use client';

import ReactMarkdown, { type Components } from 'react-markdown';
import remarkDirective from 'remark-directive';
import remarkGfm from 'remark-gfm';
import {
  parseProductImageDirective,
  PRODUCT_IMAGE_DIRECTIVE_NAME,
  readProductImage,
  SECTION_TITLES,
  toInlineMarkdown,
} from '@packages/product-description';
import { ProductDescriptionImage } from './product-description-image';
import {
  PRODUCT_FILE_URL_PREFIX,
  productDescriptionUrlTransform,
} from './product-description-rendering';
import '../../../../../../../../web/almondyoung-storefront/src/domains/products/product-details/components/product-detail-info/product-description-markdown.css';

type MutableNode = {
  type?: string;
  name?: string;
  attributes?: Record<string, unknown> | null;
  children?: MutableNode[];
  url?: string;
  alt?: string;
  data?: { hProperties?: Record<string, unknown> };
};

function isDirective(node: MutableNode): boolean {
  return (
    node.type === 'leafDirective' ||
    node.type === 'textDirective' ||
    node.type === 'containerDirective'
  );
}

function getStringAttribute(node: MutableNode, name: string): string | null {
  const value = node.attributes?.[name];
  return typeof value === 'string' ? value : null;
}

function remarkProductImageDirective() {
  return (tree: MutableNode) => {
    const walk = (node: MutableNode) => {
      const children = node.children;
      if (!children) return;

      children.forEach((child, index) => {
        if (isDirective(child) && child.name === PRODUCT_IMAGE_DIRECTIVE_NAME) {
          const parsed = parseProductImageDirective(child);
          if (parsed.ok) {
            children[index] = {
              type: 'image',
              url: `${PRODUCT_FILE_URL_PREFIX}${parsed.fileId}`,
              alt: parsed.alt,
              data: {
                hProperties: {
                  'data-product-image-file-id': parsed.fileId,
                },
              },
            };
          } else {
            const fileId = getStringAttribute(child, 'fileId');
            children[index] = {
              type: 'image',
              url: `${PRODUCT_FILE_URL_PREFIX}${fileId ?? 'invalid'}`,
              alt: getStringAttribute(child, 'alt') ?? '상품 상세 이미지',
              data: {
                hProperties: {
                  ...(fileId ? { 'data-product-image-file-id': fileId } : {}),
                  'data-product-image-error': parsed.reason,
                },
              },
            };
          }
          return;
        }

        walk(child);
      });
    };

    walk(tree);
  };
}

type ProductImageProps = React.ImgHTMLAttributes<HTMLImageElement> & {
  'data-product-image-file-id'?: string;
  'data-product-image-error'?: string;
};

const remarkPlugins = [remarkGfm, remarkDirective, remarkProductImageDirective];

const components: Components = {
  h2: ({ node, children }) => {
    const text = node?.children
      .map((c) => (c.type === 'text' ? c.value : ''))
      .join('')
      .trim();

    return (
      <h2
        className={text === SECTION_TITLES.caution ? 'pd-caution' : undefined}
      >
        {children}
      </h2>
    );
  },
  img: (props: ProductImageProps) => {
    const src = typeof props.src === 'string' ? props.src : '';
    if (!src.startsWith(PRODUCT_FILE_URL_PREFIX)) {
      const image = readProductImage({ type: 'image', url: src });

      return (
        <ProductDescriptionImage
          fileId={image ? src : null}
          alt={props.alt ?? ''}
          error={image ? null : 'raw_url_image_not_supported'}
        />
      );
    }

    return (
      <ProductDescriptionImage
        fileId={props['data-product-image-file-id'] ?? null}
        alt={props.alt ?? ''}
        error={props['data-product-image-error'] ?? null}
      />
    );
  },
};

const inlineComponents: Components = {
  ...components,
  h1: ({ children }) => <>{children}</>,
  p: ({ children }) => <>{children}</>,
};

export function ProductDescriptionMarkdown({
  value,
  part = false,
}: {
  value: string;
  part?: boolean;
}) {
  return (
    <div className={`pd-markdown${part ? ' pd-part' : ''} prose max-w-none`}>
      <ReactMarkdown
        remarkPlugins={remarkPlugins}
        urlTransform={productDescriptionUrlTransform}
        components={components}
      >
        {value}
      </ReactMarkdown>
    </div>
  );
}

export function ProductDescriptionInline({ value }: { value: string }) {
  return (
    <ReactMarkdown
      remarkPlugins={remarkPlugins}
      urlTransform={productDescriptionUrlTransform}
      components={inlineComponents}
    >
      {toInlineMarkdown(value)}
    </ReactMarkdown>
  );
}
