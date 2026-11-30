// The design system's foundations on the TV (JsHostTests): type roles, an icon mask and the focus
// outline, from the same components the web renders with react-native-web.
import { Button } from '@shared/design-system/button/Button';
import { FocusOutline } from '@shared/design-system/focus-outline/FocusOutline';
import { IconButton } from '@shared/design-system/icon-button/IconButton';
import { Icon } from '@shared/design-system/icon/Icon';
import { Heading, Text } from '@shared/design-system/text/Text';
import { AppRegistry, View } from 'react-native';
import PlayIcon from '~icons/mdi/play';

function Foundations() {
  return (
    <View style={{ padding: 100, alignItems: 'flex-start' }}>
      <Heading level={1}>Title</Heading>
      <Text tone="secondary" maxLines={2}>
        Helper
      </Text>
      <View testID="control" style={{ position: 'relative', borderRadius: '0.5rem' }}>
        <Icon size="md" color="#ff0000">
          <PlayIcon />
        </Icon>
        <FocusOutline visible radius="md" />
      </View>
      <View style={{ flexDirection: 'row', gap: 24 }}>
        <Button icon={<PlayIcon />}>Play</Button>
        <Button focused>Focused</Button>
        <IconButton label="More" icon={<PlayIcon />} tooltip="More" size="lg" />
      </View>
    </View>
  );
}

AppRegistry.registerComponent('main', () => Foundations);
