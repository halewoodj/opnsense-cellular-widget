<?php

namespace OPNsense\Cellular\Api;

use OPNsense\Base\ApiControllerBase;
use OPNsense\Core\Backend;

class StatusController extends ApiControllerBase
{
    public function readAction(): array
    {
        if (!$this->request->isGet()) {
            return ['ok' => false];
        }

        $result = json_decode((new Backend())->configdRun('cellularwidget read'), true);
        return is_array($result) ? $result : ['ok' => false];
    }
}
